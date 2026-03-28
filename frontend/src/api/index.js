import axiosClient from './axiosClient';

export const authApi = {
  register: (data) => axiosClient.post('/auth/register', data),
  login: (data) => axiosClient.post('/auth/login', data),
  googleLogin: (data) => axiosClient.post('/auth/google', data),
  forgotPassword: (email) => axiosClient.post('/auth/forgot-password', { email }),
  resetPassword: (data) => axiosClient.post('/auth/reset-password', data),
  getMe: () => axiosClient.get('/auth/me'),
};

export const petApi = {
  getAll: () => axiosClient.get('/pets'),
  getOne: (id) => axiosClient.get(`/pets/${id}`),
  create: (formData) => axiosClient.post('/pets', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  update: (id, formData) => axiosClient.put(`/pets/${id}`, formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  delete: (id) => axiosClient.delete(`/pets/${id}`),
};

export const reportApi = {
  getAll: () => axiosClient.get('/reports'),
  getOne: (id) => axiosClient.get(`/reports/${id}`),
  create: (formData) => axiosClient.post('/reports', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  updateStatus: (id, data) => axiosClient.patch(`/reports/${id}/status`, data),
};

export const appointmentApi = {
  getAll: () => axiosClient.get('/appointments'),
  getVets: () => axiosClient.get('/appointments/vets'),
  create: (data) => axiosClient.post('/appointments', data),
  update: (id, data) => axiosClient.patch(`/appointments/${id}`, data),
};

export const vaccinationApi = {
  getForPet: (petId) => axiosClient.get(`/vaccinations/${petId}`),
  getUpcoming: () => axiosClient.get('/vaccinations/upcoming'),
  add: (data) => axiosClient.post('/vaccinations', data),
};

export const adoptionApi = {
  getListings: () => axiosClient.get('/adoptions'),
  getMyListings: () => axiosClient.get('/adoptions/mine'),
  createListing: (formData) => axiosClient.post('/adoptions', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  submitRequest: (data) => axiosClient.post('/adoptions/request', data),
  getRequests: (listingId) => axiosClient.get(`/adoptions/${listingId}/requests`),
  updateRequest: (id, status) => axiosClient.patch(`/adoptions/request/${id}`, { status }),
};

export const donationApi = {
  create: (data) => axiosClient.post('/donations', data),
  getMine: () => axiosClient.get('/donations/mine'),
  getAll: () => axiosClient.get('/donations'),
  getStats: () => axiosClient.get('/donations/stats'),
};

export const nutritionApi = {
  searchFood: (q) => axiosClient.get('/nutrition/foods', { params: { q } }),
  getLogs: (petId, params) => axiosClient.get(`/nutrition/${petId}`, { params }),
  getSummary: (petId) => axiosClient.get(`/nutrition/${petId}/summary`),
  addLog: (data) => axiosClient.post('/nutrition', data),
};

export const ocrApi = {
  getRecords: (petId) => axiosClient.get(`/ocr/${petId}`),
  upload: (formData) => axiosClient.post('/ocr/upload', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
};

export const aiApi = {
  detectEmotion: (formData) => axiosClient.post('/ai/emotion', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  detectEyeDisease: (formData) => axiosClient.post('/ai/eye-disease', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  detectBreed: (formData) => axiosClient.post('/ai/breed', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  getHistory: (params) => axiosClient.get('/ai/predictions', { params }),
};
