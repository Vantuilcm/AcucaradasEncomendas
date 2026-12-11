import React, { useMemo, useState, useEffect } from 'react';
import { View, StyleSheet, ScrollView, Alert, Image, TouchableOpacity } from 'react-native';
import { TextInput, Button, Avatar, Title, Caption, Divider, Text, ActivityIndicator, Switch } from 'react-native-paper';
import * as ImagePicker from 'expo-image-picker';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useAuth } from '../contexts/AuthContext';
import { UserUtils } from '../utils/UserUtils';
import { ScreenshotProtection } from '../components/ScreenshotProtection';
import { secureLoggingService } from '../services/SecureLoggingService';
import { useAppTheme } from '../components/ThemeProvider';
import { StoreService } from '../services/StoreService';
import { s } from '../config/firebase';

const EditProfileScreen = () => {
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const navigation = useNavigation();
  const { user, updateUser } = useAuth();
  
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [addressEdited, setAddressEdited] = useState(false);
  const [commercialConfirmation, setCommercialConfirmation] = useState<{ uid: string; address: string } | null>(null);
  
  // Novos campos para Produtor
  const [storeName, setStoreName] = useState('');
  const [storeDescription, setStoreDescription] = useState('');
  const [logo, setLogo] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [storeId, setStoreId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [businessHours, setBusinessHours] = useState<any>({
    0: { open: '08:00', close: '18:00', isClosed: true },
    1: { open: '08:00', close: '18:00', isClosed: false },
    2: { open: '08:00', close: '18:00', isClosed: false },
    3: { open: '08:00', close: '18:00', isClosed: false },
    4: { open: '08:00', close: '18:00', isClosed: false },
    5: { open: '08:00', close: '18:00', isClosed: false },
    6: { open: '08:00', close: '14:00', isClosed: false },
  });
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [securityMessage, setSecurityMessage] = useState<string | null>(null);

  useEffect(() => {
    // Carregar dados do usuário atual
    let cancelled = false;
    const loadStoreData = async () => {
      if (user) {
        setName(UserUtils.getUserName(user) || '');
        setEmail(UserUtils.getUserEmail(user) || '');
        setPhone((user as any).telefone || (user as any).phone || '');
        const initialAddress = user.role === 'produtor'
          ? (typeof user.address === 'string' ? user.address : '')
          : ((user as any).endereco?.[0]?.logradouro || (user as any).address || '');
        setAddress(initialAddress);
        setAddressEdited(false);
        setCommercialConfirmation(null);
        
        if (user.role === 'produtor') {
          const storeService = new StoreService();
          const store = await storeService.getStoreByProducerId(user.id);
          if (cancelled) return;
          if (store) {
            const storeAddress = (store as any).address;
            if (store.producerId === user.id && typeof storeAddress === 'string') {
              setAddress(previous => previous === initialAddress ? storeAddress : previous);
            }
            setStoreId(store.id);
            setStoreName(store.name || '');
            setStoreDescription(store.description || '');
            setLogo(store.logo || null);
            setBanner(store.banner || null);
            if (store.businessHours) {
              setBusinessHours(store.businessHours);
            }
          }
        }
      }
    };

    loadStoreData();
    return () => { cancelled = true; };
  }, [user]);

  const pickImage = async (type: 'logo' | 'banner') => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: type === 'logo' ? [1, 1] : [16, 9],
      quality: 0.7,
    });

    if (!result.canceled && result.assets[0].uri) {
      handleUploadImage(result.assets[0].uri, type);
    }
  };

  const handleUploadImage = async (uri: string, type: 'logo' | 'banner') => {
    if (!user) return;
    
    try {
      setUploading(true);
      const response = await fetch(uri);
      const blob = await response.blob();
      
      const filename = `${type}_${Date.now()}.jpg`;
      const storagePath = `stores/${user.id}/${filename}`;
      
      const storageRef = s.ref(storagePath);
      
      await s.uploadBytes(storageRef, blob);
      const downloadURL = await s.getDownloadURL(storageRef);
      
      if (type === 'logo') setLogo(downloadURL);
      else setBanner(downloadURL);
      
      Alert.alert('Sucesso', `${type === 'logo' ? 'Logo' : 'Banner'} carregado com sucesso!`);
    } catch (err) {
      console.error('Erro no upload:', err);
      Alert.alert('Erro', 'Não foi possível carregar a imagem.');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveProfile = async () => {
    let savingCommercialAddress = false;
    setLoading(true);
    setError('');
    
    try {
      // Registrar tentativa de atualização de perfil
      secureLoggingService.security('Tentativa de atualização de perfil', {
        userId: user?.id,
        email: user?.email,
        timestamp: new Date().toISOString()
      });
      
      // Validações básicas
      if (!name.trim()) {
        throw new Error('Nome é obrigatório');
      }
      
      if (!email.trim()) {
        throw new Error('Email é obrigatório');
      }
      
      // Never infer commercial purpose from legacy profile fields.
      const isProducer = user?.role === 'produtor';
      const confirmedAddress = isProducer && commercialConfirmation !== null && typeof user.id === 'string' && user.id.length > 0 && commercialConfirmation.uid === user.id &&
        commercialConfirmation.address === address.trim() && address.trim() ? address.trim() : undefined;
      if (isProducer && addressEdited && !confirmedAddress) {
        throw new Error('Confirme o endereco comercial antes de salvar a alteracao.');
      }
      savingCommercialAddress = !!confirmedAddress;
      // Dados para atualizar
      const updateData: any = {
        nome: name,
        email,
        telefone: phone,
        ...(isProducer ? (confirmedAddress ? { address: confirmedAddress } : {}) : { address })
      };

      // Se for produtor, incluir dados da loja
      if (user?.role === 'produtor') {
        const storeService = new StoreService();
        const storeData = {
          name: storeName,
          description: storeDescription,
          logo: logo || '',
          banner: banner || '',
          producerId: user.id,
          isOpen: true,
          leadTime: 60,
          businessHours: businessHours,
          ...(confirmedAddress ? { address: confirmedAddress } : {})
        };

        if (storeId) {
          await storeService.updateStore(storeId, storeData);
        } else {
          await storeService.createStore(storeData as any);
        }
      }
      
      // Atualizar perfil usando a função correta
      if (updateUser) {
        await updateUser(updateData);
      }
      
      // Registrar sucesso na atualização
      secureLoggingService.security('Perfil atualizado com sucesso', {
        userId: user?.id,
        email: email,
        fieldsUpdated: ['name', 'email', 'phone', ...(!isProducer || confirmedAddress ? ['address'] : [])],
        timestamp: new Date().toISOString()
      });
      
      Alert.alert('Sucesso', 'Perfil atualizado com sucesso!');
      navigation.goBack();
    } catch (err: any) {
      const errorMessage = savingCommercialAddress
        ? 'Nao foi possivel concluir a atualizacao comercial. Verifique o endereco e tente novamente.'
        : err.message || 'Erro ao atualizar perfil';
      setError(errorMessage);
      
      // Registrar falha na atualização
      secureLoggingService.security('Falha na atualização de perfil', {
        userId: user?.id,
        email: user?.email,
        error: errorMessage,
        timestamp: new Date().toISOString()
      });
    } finally {
      setLoading(false);
    }
  };

  const updateDayHour = (day: number, field: 'open' | 'close' | 'isClosed', value: any) => {
    setBusinessHours((prev: any) => ({
      ...prev,
      [day]: {
        ...prev[day],
        [field]: value
      }
    }));
  };

  const getDayName = (day: number) => {
    const names = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    return names[day];
  };

  return (
    <ScreenshotProtection
      enabled={true}
      blurContent={true}
      onScreenshotDetected={() => {
        setSecurityMessage('Captura de tela detectada! Por motivos de segurança, esta ação não é permitida.');
        secureLoggingService.security('Tentativa de captura de tela na tela de edição de perfil', { 
          userId: user?.id,
          timestamp: new Date().toISOString(),
          severity: 'high'
        });
        
        // Limpar a mensagem após 5 segundos
        setTimeout(() => setSecurityMessage(null), 5000);
      }}
    >
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <Avatar.Icon size={80} icon="account" />
          <Title style={styles.title}>Editar Perfil</Title>
          <Caption>Atualize suas informações pessoais</Caption>
        </View>
        
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {securityMessage ? <Text style={styles.securityMessageText}>{securityMessage}</Text> : null}
        
        <View style={styles.form}>
          <TextInput
            label="Nome completo"
            value={name}
            onChangeText={setName}
            mode="outlined"
            style={styles.input}
          />
          
          <TextInput
            label="Email"
            value={email}
            onChangeText={setEmail}
            mode="outlined"
            keyboardType="email-address"
            style={styles.input}
          />
          
          <TextInput
            label="Telefone"
            value={phone}
            onChangeText={setPhone}
            mode="outlined"
            keyboardType="phone-pad"
            style={styles.input}
          />
          
          <TextInput
            label={user?.role === 'produtor' ? 'Endereço comercial da loja' : 'Endereço'}
            value={address}
            onChangeText={value => {
              setAddress(value);
              setAddressEdited(true);
              setCommercialConfirmation(null);
            }}
            mode="outlined"
            multiline
            numberOfLines={3}
            style={styles.input}
          />

          {user?.role === 'produtor' && (
            <>
              <Divider style={styles.divider} />
              <Title style={styles.sectionTitle}>Configurações da Loja</Title>
              <Caption>Informações que os clientes verão</Caption>
              <Caption>Para localizar sua loja, informe rua, número, bairro, cidade, UF e CEP, separados por vírgulas. Confirme apenas o endereço operacional da confeitaria.</Caption>
              <View style={styles.dayInfo}>
                <Text>Confirmo este endereço comercial</Text>
                <Switch
                  value={commercialConfirmation?.uid === user.id && commercialConfirmation?.address === address.trim()}
                  onValueChange={value => setCommercialConfirmation(value ? { uid: user.id, address: address.trim() } : null)}
                  disabled={loading || !address.trim() || !user.id}
                  color={theme.colors.primary}
                />
              </View>
              
              <TextInput
                label="Nome da Loja"
                value={storeName}
                onChangeText={setStoreName}
                mode="outlined"
                style={styles.input}
                placeholder="Ex: Doces da Vovó"
              />
              
              <TextInput
                label="Descrição da Loja"
                value={storeDescription}
                onChangeText={setStoreDescription}
                mode="outlined"
                multiline
                numberOfLines={4}
                style={styles.input}
                placeholder="Conte um pouco sobre seus doces..."
              />
              
              <Title style={styles.sectionTitle}>Visual da Loja</Title>
              <View style={styles.imageSelectionContainer}>
                <View style={styles.imageSelectionBox}>
                  <Text variant="labelMedium">Logo da Loja</Text>
                  <TouchableOpacity onPress={() => pickImage('logo')} style={styles.imagePicker}>
                    {logo ? (
                      <Image source={{ uri: logo }} style={styles.previewLogo} />
                    ) : (
                      <Avatar.Icon size={60} icon="store" />
                    )}
                    <View style={styles.editIconBadge}>
                      <Avatar.Icon size={20} icon="pencil" />
                    </View>
                  </TouchableOpacity>
                </View>

                <View style={styles.imageSelectionBox}>
                  <Text variant="labelMedium">Banner da Loja</Text>
                  <TouchableOpacity onPress={() => pickImage('banner')} style={styles.imagePicker}>
                    {banner ? (
                      <Image source={{ uri: banner }} style={styles.previewBanner} />
                    ) : (
                      <View style={styles.placeholderBanner}>
                        <Avatar.Icon size={40} icon="image" />
                      </View>
                    )}
                    <View style={styles.editIconBadge}>
                      <Avatar.Icon size={20} icon="pencil" />
                    </View>
                  </TouchableOpacity>
                </View>
              </View>

              {uploading && (
                <View style={styles.uploadingContainer}>
                  <ActivityIndicator animating={true} color={theme.colors.primary} />
                  <Text style={styles.uploadingText}>Enviando imagem...</Text>
                </View>
              )}

              <Divider style={styles.divider} />
              <Title style={styles.sectionTitle}>Horários de Funcionamento</Title>
              <Caption>Defina os horários que sua loja aceita pedidos</Caption>
              
              <View style={styles.hoursContainer}>
                {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                  <View key={day} style={styles.dayRow}>
                    <View style={styles.dayInfo}>
                      <Text style={styles.dayName}>{getDayName(day)}</Text>
                      <Switch 
                        value={!businessHours[day]?.isClosed} 
                        onValueChange={(val) => updateDayHour(day, 'isClosed', !val)}
                        color={theme.colors.primary}
                      />
                    </View>
                    
                    {!businessHours[day]?.isClosed ? (
                      <View style={styles.timeInputs}>
                        <TextInput
                          label="Abre"
                          value={businessHours[day]?.open}
                          onChangeText={(text) => updateDayHour(day, 'open', text)}
                          mode="outlined"
                          dense
                          style={styles.timeInput}
                          placeholder="08:00"
                        />
                        <Text style={styles.timeSeparator}>até</Text>
                        <TextInput
                          label="Fecha"
                          value={businessHours[day]?.close}
                          onChangeText={(text) => updateDayHour(day, 'close', text)}
                          mode="outlined"
                          dense
                          style={styles.timeInput}
                          placeholder="18:00"
                        />
                      </View>
                    ) : (
                      <Text style={styles.closedText}>Fechado</Text>
                    )}
                  </View>
                ))}
              </View>
            </>
          )}
          
          <Divider style={styles.divider} />
          
          <Button 
            mode="contained" 
            onPress={handleSaveProfile}
            loading={loading}
            disabled={loading}
            style={styles.button}
          >
            Salvar Alterações
          </Button>
          
          <Button 
            mode="outlined" 
            onPress={() => navigation.goBack()}
            style={styles.button}
          >
            Cancelar
          </Button>
        </View>
        </ScrollView>
      </SafeAreaView>
    </ScreenshotProtection>
  );
};

const createStyles = (theme: { colors: any }) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  scrollContent: {
    padding: 16,
  },
  header: {
    alignItems: 'center',
    marginBottom: 24,
  },
  title: {
    marginTop: 8,
    fontSize: 22,
  },
  form: {
    marginTop: 16,
  },
  input: {
    marginBottom: 16,
  },
  divider: {
    marginVertical: 16,
  },
  sectionTitle: {
    marginTop: 8,
    fontSize: 18,
    color: theme.colors.primary,
  },
  imageSelectionContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginVertical: 16,
  },
  imageSelectionBox: {
    alignItems: 'center',
    width: '48%',
  },
  imagePicker: {
    marginTop: 8,
    width: '100%',
    height: 100,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.1)',
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.02)',
    overflow: 'hidden',
  },
  previewLogo: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  previewBanner: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  placeholderBanner: {
    width: '100%',
    height: '100%',
    backgroundColor: 'rgba(0,0,0,0.05)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  editIconBadge: {
    position: 'absolute',
    bottom: 4,
    right: 4,
    backgroundColor: theme.colors.primary,
    borderRadius: 12,
    elevation: 2,
  },
  uploadingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    backgroundColor: 'rgba(233, 30, 99, 0.05)',
    borderRadius: 8,
    marginBottom: 16,
  },
  uploadingText: {
    marginLeft: 8,
    fontSize: 14,
    color: theme.colors.primary,
  },
  button: {
    marginVertical: 8,
  },
  errorText: {
    color: theme.colors.error,
    marginBottom: 16,
    textAlign: 'center',
  },
  securityMessageText: {
    color: theme.colors.background,
    backgroundColor: theme.colors.error,
    padding: 10,
    marginBottom: 16,
    textAlign: 'center',
    borderRadius: 5,
    fontWeight: 'bold',
  },
  hoursContainer: {
    marginTop: 16,
    backgroundColor: 'rgba(0,0,0,0.02)',
    borderRadius: 12,
    padding: 12,
  },
  dayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,0,0,0.05)',
  },
  dayInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '40%',
    justifyContent: 'space-between',
  },
  dayName: {
    fontSize: 14,
    fontWeight: '500',
    color: '#333',
  },
  timeInputs: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '55%',
    justifyContent: 'flex-end',
  },
  timeInput: {
    width: 70,
    height: 40,
    fontSize: 12,
  },
  timeSeparator: {
    marginHorizontal: 4,
    fontSize: 12,
    color: '#999',
  },
  closedText: {
    fontSize: 14,
    color: '#999',
    fontStyle: 'italic',
    width: '55%',
    textAlign: 'right',
  },
});

export default EditProfileScreen;
