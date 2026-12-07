import { api } from './api';
import { setBrandRegistry } from '../utils/brandAccess';

export const usersApi = {
  login: async (credentials) => {
    const response = await api.post('/auth/login', credentials);
    return response.data.data;
  },
  
  /**
   * Ask for an email sign-in code, and spend one.
   *
   * Resending is the SAME call as requesting: the cooldown lives on the server
   * (utils/loginOtp.js), so a separate "resend" endpoint would be a second
   * place for that policy to drift.
   */
  requestLoginOtp: async (email) => {
    const response = await api.post('/auth/otp/request', { email });
    return response.data.data;
  },

  verifyLoginOtp: async (email, code) => {
    const response = await api.post('/auth/otp/verify', { email, code });
    // Byte-for-byte the password login's payload — see auth.controller.js.
    return response.data.data;
  },

  getCurrentUser: async () => {
    const response = await api.get('/auth/me');
    const user = response.data.data;
    // The brand list for User Management's checkboxes rides with the user.
    setBrandRegistry(user?.brands);
    return user;
  },

  updateProfile: async (updates) => {
    const response = await api.patch('/auth/me', updates);
    return response.data.data;
  },

  changePassword: async (currentPassword, newPassword) => {
    const response = await api.put('/auth/me/password', { currentPassword, newPassword });
    return response.data;
  },

  /**
   * Sign out on the SERVER as well as the client.
   *
   * Logging out used to be `localStorage.removeItem('token')` alone, which left
   * the session valid until the token expired. This clears the stored refresh
   * hash and the httpOnly cookie, so the session genuinely ends.
   *
   * Never rejects: a user pressing sign-out must always end up signed out
   * locally, even if the request fails.
   */
  logout: async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignored on purpose — the local clear below is what the user sees.
    }
  },
};
