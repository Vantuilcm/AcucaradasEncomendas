import { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { PermissionsService, Permission, Role } from '../services/PermissionsService';
import { useAuth } from '../contexts/AuthContext';
import { loggingService } from '../services/LoggingService';
import { f } from '../config/firebase';

interface UsePermissionsReturn {
  loading: boolean;
  userRole: Role | null;
  hasPermission: (permission: Permission) => boolean;
  hasPermissions: (permissions: Permission[], requireAll?: boolean) => boolean;
  updatePermissions: () => Promise<void>;
  isAdmin: boolean;
  isGerente: boolean;
  isAtendente: boolean;
  isCliente: boolean;
  isEntregador: boolean;
  isProdutor: boolean;
}

export function usePermissions(): UsePermissionsReturn {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<Role | null>(null);
  const uid = (user as any)?.id;
  const owner = useMemo(() => ({ uid }), [uid]);
  const [settledOwner, setSettledOwner] = useState<typeof owner | null>(null);
  const live = useRef<typeof owner | null>(null);
  const revision = useRef(0);
  const [grant, setGrant] = useState<{ owner: typeof owner; values: Permission[] } | null>(null);
  const userPermissions = grant?.owner === owner ? grant.values : [];
  useLayoutEffect(() => {
    live.current = owner;
    return () => {
      live.current = null;
      revision.current++;
    };
  }, [owner]);
  const permissionsService = PermissionsService.getInstance();

  // Carregar papel e permissões do usuário
  useEffect(() => {
    const loadPermissions = async () => {
      if (!user || !(user as any).id) {
        setUserRole(null);
        setGrant(null);
        setLoading(false);
        return;
      }

      if (live.current !== owner) return;
      const ticket = ++revision.current;
      const valid = () => live.current === owner && revision.current === ticket;
      try {
        // Se já temos a role no objeto user, não precisamos travar a UI com loading=true
        const existingRole = (user as any).role || (user as any).activeRole;
        if (!existingRole) {
          setLoading(true);
        }

        const role = await permissionsService.getUserRole((user as any).id);
        if (!valid()) return;
        setUserRole(role);

        // Obter documento de permissões
        const permissionsDoc = await f.getDoc(f.doc('permissoes', (user as any).id));
        if (!valid()) return;

        if (permissionsDoc.exists()) {
          const permissions = permissionsDoc.data()?.permissions as Permission[] || [];
          setGrant({ owner, values: permissions });
        } else {
          // Fallback para permissões padrão do papel se não houver doc de permissões
          const defaultPermissions = permissionsService.getRolePermissions(role);
          setGrant({ owner, values: defaultPermissions });
        }
      } catch (error) {
        if (valid()) loggingService.error('Erro ao carregar permissões do usuário', { error });
      } finally {
        if (valid()) {
          setSettledOwner(owner);
          setLoading(false);
        }
      }
    };

    loadPermissions();
  }, [user, owner]);

  // Verificar se o usuário tem uma permissão específica
  const hasPermission = useCallback(
    (permission: Permission): boolean => {
      if (!user || !(user as any).id) return false;
      return userPermissions.includes(permission);
    },
    [user, userPermissions]
  );

  // Verificar se o usuário tem múltiplas permissões
  const hasPermissions = useCallback(
    (permissions: Permission[], requireAll: boolean = true): boolean => {
      if (!user || !(user as any).id) return false;

      if (requireAll) {
        // Verificar se tem todas as permissões (AND)
        return permissions.every(p => userPermissions.includes(p));
      } else {
        // Verificar se tem pelo menos uma permissão (OR)
        return permissions.some(p => userPermissions.includes(p));
      }
    },
    [user, userPermissions]
  );

  // Atualizar permissões (útil após mudanças no papel ou permissões)
  const updatePermissions = useCallback(async () => {
    if (!user || !(user as any).id) return;

    if (live.current !== owner) return;
    const ticket = ++revision.current;
    const valid = () => live.current === owner && revision.current === ticket;
    try {
      setLoading(true);
      const role = await permissionsService.getUserRole((user as any).id);
      if (!valid()) return;
      setUserRole(role);

      // Obter documento de permissões
      const permissionsDoc = await f.getDoc(f.doc('permissoes', (user as any).id));
      if (!valid()) return;

      if (permissionsDoc.exists()) {
        const permissions = permissionsDoc.data()?.permissions as Permission[] || [];
        setGrant({ owner, values: permissions });
      } else {
        // Se não existir, usar permissões padrão do papel
        const defaultPermissions = permissionsService.getRolePermissions(role);
        setGrant({ owner, values: defaultPermissions });
      }
    } catch (error) {
      if (valid()) loggingService.error('Erro ao atualizar permissões', { error });
    } finally {
      if (valid()) {
        setSettledOwner(owner);
        setLoading(false);
      }
    }
  }, [user, owner]);

  // Verificações de papel para conveniência
  const activeRole = ((user as any)?.role || (user as any)?.activeRole || '').toLowerCase();

  const isAdmin = activeRole === Role.ADMIN || (user as any)?.role === 'admin';
  const isGerente = activeRole === Role.GERENTE;
  const isAtendente = activeRole === Role.ATENDENTE;
  const isCliente = activeRole === Role.CLIENTE || activeRole === 'comprador' || activeRole === 'customer';
  const isEntregador = activeRole === Role.ENTREGADOR || (user as any)?.role === 'entregador';
  const isProdutor = activeRole === 'produtor' || activeRole === 'producer' || (user as any)?.role === 'produtor';

  return {
    loading: loading || (!!uid && settledOwner !== owner),
    userRole: activeRole as Role,
    hasPermission,
    hasPermissions,
    updatePermissions,
    isAdmin,
    isGerente,
    isAtendente,
    isCliente,
    isEntregador,
    isProdutor,
  };
}

export default usePermissions;
