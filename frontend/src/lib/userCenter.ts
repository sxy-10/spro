import { request } from './http';
import { track } from './track';

export type FavoriteTarget = 'PRODUCT' | 'POI' | 'ITINERARY';
export interface Favorite {
  id: string;
  title: string;
  subtitle?: string;
  target_type: FavoriteTarget;
  target_id: string;
  is_public: 0 | 1;
}
export interface Subscription {
  id: string;
  topic_type: 'PRODUCT' | 'CITY' | 'SECKILL' | 'POI';
  target_id: string;
  title?: string;
  enabled: 0 | 1;
}
export interface Footprint { id: string; city: string; province?: string; note?: string; visited_at: string; }
export interface Ticket { id: string; order_id: string; title?: string; ticket_no: string; status: string; issued_at: string; }
export interface Notice {
  id: string;
  category: string;
  title: string;
  content: string;
  is_read: boolean | 0 | 1;
  created_at: string;
  link: 'orders' | 'consult' | null;
  target_id?: string | null;
}

export function addFavorite(target: FavoriteTarget, id: string) {
  return request('/favorites', 'POST', { target_type: target, target_id: id }).then(result => {
    track('favorite', target, id);
    return result;
  });
}

export function addSubscription(type: Subscription['topic_type'], id: string) {
  return request('/subscriptions', 'POST', { topic_type: type, target_id: id });
}
