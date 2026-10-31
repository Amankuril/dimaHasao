import axios from 'axios';


import { API_BASE_URL } from '../config/apiConfig';
import { requestOtp, verifyOtp, completeSignup, AUDIENCE } from '../../../services/auth/otpAuthClient';
import { cachedRead, keyFor, TTL } from '@/shared/utils/apiCache';
import { setPartnerSession, getPartnerToken, clearPartnerSession } from '../utils/partnerAuth';

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000,
});

// Interceptor to add Token and Log
// Admin screens run on the platform admin session; partner/consumer screens use
// the consumer token. The backend accepts both (see hotel authMiddleware).
/**
 * The route the user is actually on.
 *
 * The native shells run the app on HashRouter (see app/providers.jsx), so the
 * route lives in the hash and `pathname` is only where index.html was served
 * from — the Hotel APK sits on /hotel/partner for the whole session. Reading
 * pathname alone mistook every in-app route for the launch path.
 */
const currentRoute = () => {
  const hash = String(window.location?.hash || '');
  if (hash.startsWith('#/')) return hash.slice(1).split('?')[0];
  return String(window.location?.pathname || '');
};

/*
 * The partner session has its own keys.
 *
 * It used to live in the bare `token` / `user` entries — the same ones the
 * consumer app writes, the Taxi axios instance clears on any 401, and
 * `clearModuleAuth('user')` deletes by name. Any of those firing signed a hotel
 * partner out while every other panel, whose tokens are namespaced, stayed
 * signed in. That is why closing the wrapper and reopening the hotel module
 * landed back on the login screen.
 *
 * The legacy keys are still read so partners already signed in are not ejected
 * by this change; they move onto the namespaced ones at their next sign-in.
 */
const isPartnerRoute = () => currentRoute().startsWith('/hotel/partner');

const resolveToken = () => {
  const route = currentRoute();
  const adminToken = localStorage.getItem('admin_accessToken');
  const partnerToken = getPartnerToken();
  const genericToken = localStorage.getItem('token');

  if (route.includes('/admin')) return adminToken || genericToken;
  if (isPartnerRoute()) return partnerToken || adminToken;
  return genericToken || partnerToken || adminToken;
};

api.interceptors.request.use((config) => {
  const token = resolveToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
}, (error) => Promise.reject(error));

// Interceptor to handle 401 Unauthorized (Token invalid/expired)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response ? error.response.status : null;
    const isBlocked = error.response?.data?.isBlocked;

    if (status === 401 || (status === 403 && isBlocked)) {
      const path = currentRoute();
      // Admin sessions are owned by the platform shell — don't clear them here.
      if (!path.includes('/admin')) {
        if (path.startsWith('/hotel/partner')) {
          clearPartnerSession();
        } else {
          localStorage.removeItem('token');
          localStorage.removeItem('user');
        }
        if (!path.includes('/login') && !path.includes('/otp')) {
          // The partner panel has its own login. Sending a partner to the
          // consumer one ejected them from the module entirely: every partner
          // page fires a request on mount, so opening one without a partner
          // session bounced straight to /app with no route back.
          const loginRoute = path.startsWith('/hotel/partner')
            ? '/hotel/partner/login'
            : '/app/login';

          // Under HashRouter the route is the hash, so assigning a pathname
          // would reload the whole document for an in-app navigation.
          if (String(window.location?.hash || '').startsWith('#/')) {
            window.location.hash = `#${loginRoute}`;
          } else {
            window.location.href = loginRoute;
          }
        }
      }
    }
    return Promise.reject(error);
  }
);

/** Hotel's two roles map onto two audiences of the shared auth service. */
const PARTNER_ROLES = ['partner', 'broker', 'agent', 'seller'];
const audienceForRole = (role) =>
  PARTNER_ROLES.includes(String(role || '').toLowerCase())
    ? AUDIENCE.HOTEL_PARTNER
    : AUDIENCE.USER;

// User Auth Services
export const authService = {
  // Send OTP
  // Hotel signs in through the shared auth surface. Guests are the consumer
  // super-app account (`user`); partners are their own app (`hotel-partner`).
  // `api` is scoped to /api/v1/hotel, hence the platform-rooted client.
  sendOtp: async (phone, type = 'login', role = 'user') => {
    try {
      return await requestOtp(audienceForRole(role), phone, { type });
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Verify OTP & Login/Register
  verifyOtp: async (data = {}) => {
    try {
      const { phone, otp, role = 'user', ...payload } = data;
      const result = await verifyOtp(audienceForRole(role), phone, otp, payload);
      const token = result.token || result.accessToken;

      if (token) {
        // Partners get their own keys; guests keep the shared consumer ones.
        // Writing a partner session into `token` is what let unrelated code
        // sign them out — see utils/partnerAuth.js.
        if (PARTNER_ROLES.includes(String(role).toLowerCase())) {
          setPartnerSession(token, result.user, result.refreshToken);
        } else {
          localStorage.setItem('token', token);
          localStorage.setItem('user', JSON.stringify(result.user));
        }
      }

      return result;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Verify Partner OTP & Register
  /**
   * Finish a partner signup that verify answered with `onboarding`.
   * `signupToken` is the proof the phone passed its OTP.
   */
  completePartnerSignup: async (signupToken, payload = {}) => {
    try {
      const result = await completeSignup(AUDIENCE.HOTEL_PARTNER, signupToken, payload);
      const token = result.token || result.accessToken;

      if (token) {
        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(result.user));
      }

      return result;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  verifyPartnerOtp: async (data = {}) => {
    try {
      const { phone, otp, ...payload } = data;
      return await verifyOtp(AUDIENCE.HOTEL_PARTNER, phone, otp, payload);
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Initiate Partner Registration (Step 1 & 2)
  registerPartner: async (data) => {
    try {
      const response = await api.post('/auth/partner/register', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Upload Partner Docs
  uploadDocs: async (formData) => {
    try {
      const response = await api.post('/auth/partner/upload-docs', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Delete Partner Doc
  deleteDoc: async (publicId) => {
    try {
      const response = await api.post('/auth/partner/delete-doc', { publicId });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Upload Partner Docs via Base64 (Flutter Camera)
  uploadDocsBase64: async (images) => {
    try {
      const response = await api.post('/auth/partner/upload-docs-base64', { images });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Update Profile
  updateProfile: async (data) => {
    try {
      const response = await api.put('/auth/update-profile', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Logout
  logout: () => {
    // Signing out of the partner panel must not sign out a consumer session in
    // the same browser, and vice versa.
    if (isPartnerRoute()) {
      clearPartnerSession();
      return;
    }
    localStorage.removeItem('token');
    localStorage.removeItem('user');
  }
};



// Booking Services
export const bookingService = {
  create: async (bookingData) => {
    try {
      const response = await api.post('/bookings', bookingData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getMyBookings: async (type) => {
    try {
      const url = type ? `/bookings/my?type=${type}` : '/bookings/my';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getPartnerBookings: async (status) => {
    try {
      const url = status ? `/bookings/partner?status=${status}` : '/bookings/partner';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getBookingDetail: async (id) => {
    try {
      const response = await api.get(`/bookings/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getPartnerBookingDetail: async (id) => {
    try {
      const response = await api.get(`/bookings/${id}/partner-detail`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getInvoice: async (id) => {
    try {
      const response = await api.get(`/bookings/${id}/invoice`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getPartnerRevenueReport: async (params = {}) => {
    try {
      const response = await api.get('/bookings/partner/revenue-report', { params });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  markAsPaid: async (id) => {
    try {
      const response = await api.put(`/bookings/${id}/mark-paid`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  markNoShow: async (id) => {
    try {
      const response = await api.put(`/bookings/${id}/no-show`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  checkIn: async (id) => {
    try {
      const response = await api.put(`/bookings/${id}/check-in`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  checkOut: async (id, force = false) => {
    try {
      const url = force ? `/bookings/${id}/check-out?force=true` : `/bookings/${id}/check-out`;
      const response = await api.put(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  cancel: async (bookingId, reason) => {
    try {
      const response = await api.post(`/bookings/${bookingId}/cancel`, { reason });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },


};

// Property Services (New)
export const propertyService = {
  createProperty: async (propertyData) => {
    try {
      // Ensure structureDetails is included if present
      const response = await api.post('/properties', propertyData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Alias for backward compatibility with wizards
  create: async (propertyData) => {
    return propertyService.createProperty(propertyData);
  },
  upsertDocuments: async (propertyId, documents) => {
    try {
      const response = await api.post(`/properties/${propertyId}/documents`, { documents });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  update: async (id, data) => {
    try {
      const response = await api.put(`/properties/${id}`, data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  delete: async (id) => {
    try {
      const response = await api.delete(`/properties/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  addRoomType: async (propertyId, data) => {
    try {
      const response = await api.post(`/properties/${propertyId}/room-types`, data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  updateRoomType: async (propertyId, roomTypeId, data) => {
    try {
      const response = await api.put(`/properties/${propertyId}/room-types/${roomTypeId}`, data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  deleteRoomType: async (propertyId, roomTypeId) => {
    try {
      const response = await api.delete(`/properties/${propertyId}/room-types/${roomTypeId}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getMy: async (filters = {}) => {
    try {
      const params = new URLSearchParams(filters).toString();
      const url = params ? `/properties/my?${params}` : '/properties/my';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getPublic: async (filters = {}) => {
    try {
      const params = new URLSearchParams(filters).toString();
      const url = params ? `/properties?${params}` : '/properties';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getDetails: async (id) => {
    try {
      const response = await api.get(`/properties/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
};


// Hotel Services (Updated)
export const hotelService = {
  getAll: async (filters = {}) => {
    try {
      const params = new URLSearchParams(filters).toString();
      const url = params ? `/properties?${params}` : '/properties';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getById: async (id) => {
    try {
      const response = await api.get(`/properties/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getMyHotels: async (filters = {}) => {
    try {
      const params = new URLSearchParams(filters).toString();
      const url = params ? `/properties/my?${params}` : '/properties/my';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getCurrentLocation: async () => {
    try {
      const response = await api.get('/hotels/location/current');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  uploadImages: async (formData) => {
    try {
      const response = await api.post('/hotels/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  uploadImagesBase64: async (images) => {
    try {
      const response = await api.post('/hotels/upload-base64', { images });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getAddressFromCoordinates: async (lat, lng) => {
    try {
      const response = await api.post('/hotels/location/address', { lat, lng });
      return response.data;
    } catch (error) {
      const err = error.response?.data || { message: error.message };
      if (!err?.mapsUnavailable) console.error('[getAddressFromCoordinates] Backend error:', err);
      throw err;
    }
  },
  saveOnboardingStep: async (data) => {
    try {
      const response = await api.post('/hotels/onboarding/save-step', data);
      return response.data;
    } catch (error) {
      console.warn("Draft Save Error:", error);
      if (error.response && error.response.status === 404) {
        const errObj = typeof error.response.data === 'object' ? { ...error.response.data } : { message: error.response.data };
        errObj.status = 404;
        throw errObj;
      }
      throw error.response?.data || error.message;
    }
  },
  searchLocation: async (query) => {
    try {
      const response = await api.get(`/hotels/location/search?query=${encodeURIComponent(query)}`);
      return response.data;
    } catch (error) {
      const err = error.response?.data || { message: error.message };
      // A deployment without a Maps key answers 503 with this flag. That is an
      // expected state the caller handles, not something to log on every keystroke.
      if (!err?.mapsUnavailable) console.error('[searchLocation] Backend error:', err);
      throw err;
    }
  },
  calculateDistance: async (originLat, originLng, destLat, destLng) => {
    try {
      const response = await api.get(`/hotels/location/distance?originLat=${originLat}&originLng=${originLng}&destLat=${destLat}&destLng=${destLng}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  deleteHotel: async (id) => {
    try {
      const response = await api.delete(`/hotels/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Notification Methods for Partners
  getNotifications: async (page = 1, limit = 20) => {
    try {
      const response = await api.get(`/hotels/notifications?page=${page}&limit=${limit}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  markAllNotificationsRead: async () => {
    try {
      const response = await api.put('/hotels/notifications/read-all');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  deleteNotifications: async (ids) => {
    try {
      const response = await api.delete('/hotels/notifications', { data: { ids } });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  deleteImage: async (url, publicId) => {
    try {
      const response = await api.post('/hotels/delete-image', { url, publicId });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

// User Profile Services
export const userService = {
  getProfile: async () => {
    try {
      const response = await api.get('/users/profile');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  updateProfile: async (data) => {
    try {
      const response = await api.put('/users/profile', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Get Saved Hotels
  getSavedHotels: async () => {
    try {
      const response = await api.get('/users/saved-hotels');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Toggle Saved Hotel
  toggleSavedHotel: async (hotelId) => {
    try {
      const response = await api.post(`/users/saved-hotels/${hotelId}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Update FCM Token
  updateFcmToken: async (fcmToken, platform = 'web') => {
    try {
      const response = await api.put('/users/fcm-token', { fcmToken, platform });
      return response.data;
    } catch (error) {
      console.warn('FCM Token Update Failed:', error);
      return null;
    }
  },

  // Get Notifications
  getNotifications: async (page = 1, limit = 20) => {
    try {
      const response = await api.get(`/users/notifications?page=${page}&limit=${limit}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Delete Notifications (Bulk)
  deleteNotifications: async (ids) => {
    try {
      // Use DELETE method with data body (supported by Axios)
      const response = await api.delete('/users/notifications', { data: { ids } });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  // Mark All Notifications Read
  markAllNotificationsRead: async () => {
    try {
      const response = await api.put('/users/notifications/read-all');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

// Offer & Coupon Services
export const offerService = {
  // Use by users to see available coupons
  getActive: async () => {
    return cachedRead(
      'hotel:offers',
      async () => {
        const response = await api.get('/offers');
        return response.data;
      },
      { ttl: TTL.PANEL },
    ).catch((error) => {
      throw error.response?.data || error.message;
    });
  },
  // Validate coupon before booking
  validate: async (code, bookingAmount) => {
    try {
      const response = await api.post('/offers/validate', { code, bookingAmount });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Get all for admin management
  getAll: async () => {
    try {
      const response = await api.get('/offers/all');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  // Create new (Admin)
  create: async (offerData) => {
    try {
      const response = await api.post('/offers', offerData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};



export const paymentService = {
  createOrder: async (bookingId) => {
    try {
      const response = await api.post('/payments/create-order', { bookingId });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  verifyPayment: async (paymentData) => {
    try {
      const response = await api.post('/payments/verify', paymentData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

export const legalService = {
  getPage: async (audience, slug) => {
    return cachedRead(
      keyFor('hotel:info', `${audience}/${slug}`),
      async () => {
        const response = await api.get(`/info/${audience}/${slug}`);
        return response.data;
      },
      { ttl: TTL.CATALOGUE },
    ).catch((error) => {
      throw error.response?.data || error.message;
    });
  },
  getPlatformStatus: async () => {
    return cachedRead(
      'hotel:platform-status',
      async () => {
        const response = await api.get('/info/platform/status');
        return response.data;
      },
      { ttl: TTL.CATALOGUE },
    ).catch((error) => {
      throw error.response?.data || error.message;
    });
  },
  getFinancialSettings: async () => {
    return cachedRead(
      'hotel:platform-financials',
      async () => {
        const response = await api.get('/info/platform/financials');
        return response.data;
      },
      { ttl: TTL.CATALOGUE },
    ).catch((error) => {
      throw error.response?.data || error.message;
    });
  },
  submitContact: async (audience, payload) => {
    try {
      const response = await api.post(`/contact/${audience}`, payload);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

// Availability & Inventory Services
export const availabilityService = {
  check: async (params) => {
    try {
      const response = await api.get('/availability/check', { params });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  createWalkIn: async (data) => {
    try {
      const response = await api.post('/availability/partner/walkin', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  createExternal: async (data) => {
    try {
      const response = await api.post('/availability/partner/external-booking', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  blockDates: async (data) => {
    try {
      const response = await api.post('/availability/partner/block-inventory', data);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getLedger: async (params) => {
    try {
      const response = await api.get('/availability/partner/ledger', { params });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

export const reviewService = {
  getPropertyReviews: async (propertyId) => {
    try {
      const response = await api.get(`/reviews/${propertyId}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  createReview: async (reviewData) => {
    try {
      const response = await api.post('/reviews', reviewData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getPartnerStats: async () => {
    try {
      const response = await api.get('/reviews/partner/stats');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getAllPartnerReviews: async (status) => {
    try {
      const url = status ? `/reviews/partner/all?status=${status}` : '/reviews/partner/all';
      const response = await api.get(url);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  reply: async (reviewId, reply) => {
    try {
      const response = await api.post(`/reviews/${reviewId}/reply`, { reply });
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  toggleHelpful: async (reviewId) => {
    try {
      const response = await api.post(`/reviews/${reviewId}/helpful`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

export const referralService = {
  getMyStats: async () => {
    try {
      const response = await api.get('/referrals/my-stats');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },
  getActiveProgram: async () => {
    try {
      const response = await api.get('/referrals/program/active');
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

export const handleResponse = (response) => response.data;

export const handleError = (error) => {
  throw error.response?.data || error.message;
};

/* --- FAQ SERVICES --- */
export const faqService = {
  // Public - Get active FAQs for an audience
  getFaqs: async (audience) => {
    return cachedRead(
      keyFor('hotel:faqs', audience),
      async () => {
        const response = await api.get(`/faqs?audience=${audience}`);
        return response.data;
      },
      { ttl: TTL.CATALOGUE },
    ).catch((error) => {
      throw error.response?.data || error.message;
    });
  },

  // Admin - Get all FAQs
  getAllFaqsAdmin: async (audience) => {
    try {
      const response = await api.get(`/faqs/admin?audience=${audience}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  createFaq: async (faqData) => {
    try {
      const response = await api.post('/faqs', faqData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  updateFaq: async (id, faqData) => {
    try {
      const response = await api.put(`/faqs/${id}`, faqData);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  },

  deleteFaq: async (id) => {
    try {
      const response = await api.delete(`/faqs/${id}`);
      return response.data;
    } catch (error) {
      throw error.response?.data || error.message;
    }
  }
};

export default api;
