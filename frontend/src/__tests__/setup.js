// Global test setup for frontend
import '@testing-library/jest-dom';

jest.mock('../config.js', () => ({
  API_URL: '/spandan/api',
  BASE_PATH: '/spandan',
  SOCKET_URL: ''
}));
