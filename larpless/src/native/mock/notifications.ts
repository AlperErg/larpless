import type { NotificationsApi } from '../../contracts/native';

let granted = false;

export const mockNotifications: NotificationsApi = {
  status: async () => (granted ? 'granted' : 'notDetermined'),
  requestPermission: async () => {
    granted = true;
    return 'granted';
  },
  openSettings: async () => {
    console.log('[mock notifications] openSettings');
  },
  post: async (n) => {
    console.log('[mock notifications] post', n.id, n.title);
  },
};
