import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { View, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { IconButton, Text, useTheme } from 'react-native-paper';
import { useAuth } from '../contexts/AuthContext';
import { UserUtils } from '../utils/UserUtils';
import { Product } from '../types/Product';
import { SocialService } from '../services/SocialService';
import { WishlistService } from '../services/WishlistService';
import * as Haptics from 'expo-haptics';

interface ProductSocialActionsProps {
  product: Product;
  onShare?: () => void;
}

export function ProductSocialActions(props: ProductSocialActionsProps) {
  const { user } = useAuth();
  const userId = UserUtils.getUserId(user);
  return <ProductSocialActionsSession key={JSON.stringify([userId || null, props.product?.id || null])} {...props} />;
}

function ProductSocialActionsSession({ product, onShare }: ProductSocialActionsProps) {
  const theme = useTheme();
  const { user } = useAuth();
  const [inWishlist, setInWishlist] = useState(false);
  const [loading, setLoading] = useState(false);
  const live = useRef(false);
  const sequence = useRef(0);
  const mutation = useRef<number | null>(null);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      sequence.current++;
      mutation.current = null;
    };
  }, []);

  const socialService = SocialService.getInstance();
  const wishlistService = WishlistService.getInstance();

  // Verificar se o produto está na lista de desejos do usuário
  useEffect(() => {
    let isMounted = true;
    const request = sequence.current;
    
    const checkWishlist = async () => {
      try {
        const userId = UserUtils.getUserId(user);
        if (!userId || !product?.id || mutation.current !== null) return;
        
        const isInList = await wishlistService.isInWishlist(userId, product.id);
        if (isMounted && live.current && sequence.current === request) {
          setInWishlist(isInList);
        }
      } catch (error) {
        console.error('Erro ao verificar lista de desejos:', error);
      }
    };

    checkWishlist();
    return () => { isMounted = false; };
  }, [user, product?.id]);

  // Função para compartilhar o produto
  const handleShare = async () => {
    try {
      if (!product) return;
      setLoading(true);
      await socialService.shareProduct(product);

      // Feedback tátil
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      // Callback após compartilhamento bem-sucedido
      if (onShare) {
        onShare();
      }
    } catch (error) {
      console.error('Erro ao compartilhar:', error);
      Alert.alert('Erro', 'Não foi possível compartilhar o produto.');
    } finally {
      setLoading(false);
    }
  };

  // Função para adicionar/remover da lista de desejos
  const handleWishlist = async () => {
    if (!live.current || mutation.current !== null || loading) return;
    const userId = UserUtils.getUserId(user);
    if (!userId) {
      Alert.alert(
        'Faça login',
        'Para adicionar produtos à sua lista de desejos, você precisa estar logado.',
        [
          { text: 'Cancelar', style: 'cancel' },
          { 
            text: 'Fazer Login',
            onPress: () => {
              /* TODO: Navegar para tela de login */
            },
          },
        ]
      );
      return;
    }

    if (!product?.id) return;
    const request = ++sequence.current;
    mutation.current = request;
    const isCurrent = () => live.current && mutation.current === request;
    try {
      setLoading(true);
      const confirmed = inWishlist
        ? await wishlistService.removeFromWishlist(userId, product.id)
        : await wishlistService.addToWishlist(userId, product.id);
      if (!isCurrent()) return;
      if (confirmed !== true) {
        Alert.alert('Erro', 'Não foi possível atualizar sua lista de desejos.');
        return;
      }
      setInWishlist(!inWishlist);
      Haptics.impactAsync(inWishlist ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium);
    } catch (error) {
      if (isCurrent()) {
        console.error('Erro ao atualizar lista de desejos:', error);
        Alert.alert('Erro', 'Não foi possível atualizar sua lista de desejos.');
      }
    } finally {
      if (isCurrent()) {
        mutation.current = null;
        setLoading(false);
      }
    }
  };

  // Função para convidar amigos a conhecer o produto
  const handleInviteFriends = () => {
    try {
      if (!user) {
        Alert.alert('Faça login', 'Para convidar amigos, você precisa estar logado.', [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Fazer Login',
            onPress: () => {
              /* TODO: Navegar para tela de login */
            },
          },
        ]);
        return;
      }

      // TODO: Implementar modal para inserir emails dos amigos
      Alert.alert(
        'Convide seus amigos',
        'Em breve você poderá convidar seus amigos para conhecer este produto!',
        [{ text: 'OK', style: 'default' }]
      );
    } catch (error) {
      console.error('Erro ao convidar amigos:', error);
      Alert.alert('Erro', 'Não foi possível abrir o convite.');
    }
  };

  return (
    <View style={styles.container}>
      <TouchableOpacity style={styles.actionButton} onPress={handleWishlist} disabled={loading}>
        <IconButton
          icon={inWishlist ? 'heart' : 'heart-outline'}
          size={26}
          iconColor={inWishlist ? (theme?.colors?.error || '#FF0000') : (theme?.colors?.onSurface || '#000000')}
          disabled={loading}
        />
        <Text style={styles.actionText}>{inWishlist ? 'Adicionado' : 'Favoritar'}</Text>
      </TouchableOpacity>

      <View style={styles.divider} />

      <TouchableOpacity style={styles.actionButton} onPress={handleShare} disabled={loading}>
        <IconButton
          icon="share-variant"
          size={26}
          iconColor={theme?.colors?.onSurface || '#000000'}
          disabled={loading}
        />
        <Text style={styles.actionText}>Compartilhar</Text>
      </TouchableOpacity>

      <View style={styles.divider} />

      <TouchableOpacity
        style={styles.actionButton}
        onPress={handleInviteFriends}
        disabled={loading}
      >
        <IconButton
          icon="account-multiple-plus"
          size={26}
          iconColor={theme?.colors?.onSurface || '#000000'}
          disabled={loading}
        />
        <Text style={styles.actionText}>Convidar</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 16,
    paddingVertical: 8,
    paddingHorizontal: 16,
    backgroundColor: '#f8f8f8',
    borderRadius: 12,
  },
  actionButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 12,
    marginTop: -4,
    textAlign: 'center',
  },
  divider: {
    width: 1,
    height: 30,
    backgroundColor: '#e0e0e0',
  },
});
