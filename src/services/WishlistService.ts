import { db, f } from '../config/firebase';
import { Product } from '../types/Product';

export interface WishlistItem {
  productId: string;
  dateAdded: Date;
}

export interface Wishlist {
  id: string;
  userId: string;
  name: string;
  items: WishlistItem[];
  isPublic: boolean;
  dateCreated: Date;
  dateUpdated: Date;
}

export class WishlistService {
  private static instance: WishlistService;

  private constructor() {
  }

  public static getInstance(): WishlistService {
    if (!WishlistService.instance) {
      WishlistService.instance = new WishlistService();
    }
    return WishlistService.instance;
  }

  /**
   * Obtém a lista de desejos de um usuário
   */
  public async getWishlistByUserId(userId: string): Promise<Wishlist | null> {
    try {
      const wishlistsRef = f.collection('wishlists');
      const querySnapshot = await f.getDocs(
        f.query(wishlistsRef, f.where('userId', '==', userId))
      );

      if (querySnapshot.empty) {
        // Criar uma lista de desejos padrão para o usuário
        const newWishlist: Omit<Wishlist, 'id'> = {
          userId,
          name: 'Minha Lista de Desejos',
          items: [],
          isPublic: false,
          dateCreated: new Date(),
          dateUpdated: new Date(),
        };

        if (!userId) return null;
        const id = 'wishlist_uid_' + encodeURIComponent(userId);
        if (id.length > 1500) return null;
        const wishlistRef = f.doc(db, 'wishlists', id);
        return await f.runTransaction(async (transaction: any) => {
          const snapshot = await transaction.get(wishlistRef);
          if (snapshot.exists()) {
            const current = snapshot.data() as Wishlist;
            if (current.userId !== userId || !Array.isArray(current.items)) return null;
            return { ...current, id };
          }
          transaction.set(wishlistRef, newWishlist);
          return { id, ...newWishlist };
        });
      }

      const wishlistDoc = querySnapshot.docs[0];
      return { id: wishlistDoc.id, ...(wishlistDoc.data() as any as Omit<Wishlist, 'id'>) };
    } catch (error) {
      console.error('Erro ao buscar lista de desejos:', error);
      return null;
    }
  }

  /**
   * Adiciona um produto à lista de desejos
   */
  public async addToWishlist(userId: string, productId: string): Promise<boolean> {
    try {
      const wishlist = await this.getWishlistByUserId(userId);

      if (!wishlist) {
        throw new Error('Não foi possível encontrar ou criar a lista de desejos');
      }

      const wishlistRef = f.doc(db, 'wishlists', wishlist.id);
      const dateAdded = new Date();
      return await f.runTransaction(async (transaction: any) => {
        const snapshot = await transaction.get(wishlistRef);
        if (!snapshot.exists()) return false;
        const current = snapshot.data() as Wishlist;
        if (current.userId !== userId || !Array.isArray(current.items)) return false;
        if (current.items.some(item => item.productId === productId)) return true;

        transaction.update(wishlistRef, {
          items: [...current.items, { productId, dateAdded }],
          dateUpdated: new Date(),
        });
        return true;
      });
    } catch (error) {
      console.error('Erro ao adicionar produto à lista de desejos:', error);
      return false;
    }
  }

  /**
   * Remove um produto da lista de desejos
   */
  public async removeFromWishlist(userId: string, productId: string): Promise<boolean> {
    try {
      const wishlist = await this.getWishlistByUserId(userId);

      if (!wishlist) {
        return false;
      }

      const wishlistRef = f.doc(db, 'wishlists', wishlist.id);
      return await f.runTransaction(async (transaction: any) => {
        const snapshot = await transaction.get(wishlistRef);
        if (!snapshot.exists()) return false;
        const current = snapshot.data() as Wishlist;
        if (current.userId !== userId || !Array.isArray(current.items)) return false;

        transaction.update(wishlistRef, {
          items: current.items.filter(item => item.productId !== productId),
          dateUpdated: new Date(),
        });
        return true;
      });
    } catch (error) {
      console.error('Erro ao remover produto da lista de desejos:', error);
      return false;
    }
  }

  /**
   * Verifica se um produto está na lista de desejos
   */
  public async isInWishlist(userId: string, productId: string): Promise<boolean> {
    try {
      const wishlistsRef = f.collection('wishlists');
      const querySnapshot = await f.getDocs(
        f.query(wishlistsRef, f.where('userId', '==', userId))
      );

      if (querySnapshot.empty) {
        return false;
      }

      const wishlist = querySnapshot.docs[0].data() as Omit<Wishlist, 'id'>;
      return wishlist.items.some(item => item.productId === productId);
    } catch (error) {
      console.error('Erro ao verificar produto na lista de desejos:', error);
      return false;
    }
  }

  /**
   * Atualiza as configurações de privacidade da lista de desejos
   */
  public async updateWishlistPrivacy(userId: string, isPublic: boolean): Promise<boolean> {
    try {
      const wishlist = await this.getWishlistByUserId(userId);

      if (!wishlist) {
        return false;
      }

      await f.updateDoc(f.doc(db, 'wishlists', wishlist.id), {
        isPublic,
        dateUpdated: new Date(),
      });

      return true;
    } catch (error) {
      console.error('Erro ao atualizar privacidade da lista de desejos:', error);
      return false;
    }
  }

  /**
   * Obtém os produtos da lista de desejos
   */
  public async getWishlistProducts(userId: string): Promise<Product[]> {
    try {
      const wishlist = await this.getWishlistByUserId(userId);

      if (!wishlist || wishlist.items.length === 0) {
        return [];
      }

      // Obter detalhes de cada produto
      const products = await Promise.all(
        wishlist.items.map(async item => {
          const productRef = await f.getDoc(f.doc(db, 'produtos', item.productId));
          return productRef.exists()
            ? ({ id: productRef.id, ...(productRef.data() as any as Omit<Product, 'id'>) } as Product)
            : null;
        })
      );

      return products.filter((product): product is Product => product !== null);
    } catch (error) {
      console.error('Erro ao obter produtos da lista de desejos:', error);
      return [];
    }
  }
}
