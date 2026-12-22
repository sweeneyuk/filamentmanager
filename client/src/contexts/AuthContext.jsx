import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';
import { takeRememberedPage } from '../lib/returnTo.js';

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [ssoConfigured, setSsoConfigured] = useState(false);

  useEffect(() => {
    // Single sign-on comes back with the token after the #, which is never sent to a server
    const urlParams = new URLSearchParams(window.location.hash.slice(1));
    const urlToken = urlParams.get('token');
    if (urlToken) {
      localStorage.setItem('token', urlToken);
      window.history.replaceState({}, document.title, window.location.pathname);
      const page = takeRememberedPage();
      if (page) {
        window.location.replace(page);
        return undefined;
      }
    }

    const token = localStorage.getItem('token');
    
    // Set default axios headers
    if (token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    }

    // Set up interceptor to catch 401s or 403 setup required
    const interceptor = axios.interceptors.response.use(
      response => response,
      error => {
        if (error.response?.data?.setupRequired) {
          setSetupRequired(true);
        } else if (error.response?.status === 401) {
          logout();
        }
        return Promise.reject(error);
      }
    );

    // Initial check
    const checkAuth = async () => {
      try {
        const res = await axios.get('/api/auth/setup-check');
        if (res.data.ssoConfigured) setSsoConfigured(true);
        
        if (res.data.setupRequired) {
          setSetupRequired(true);
          setLoading(false);
          return;
        }

        if (token) {
          const verifyRes = await axios.get('/api/auth/verify');
          if (verifyRes.data.valid) {
            if (verifyRes.data.token) {
              localStorage.setItem('token', verifyRes.data.token);
              axios.defaults.headers.common['Authorization'] = `Bearer ${verifyRes.data.token}`;
            }
            setUser(verifyRes.data.user);
          } else {
            localStorage.removeItem('token');
            delete axios.defaults.headers.common['Authorization'];
          }
        }
      } catch (err) {
        console.error('Auth check failed:', err);
      } finally {
        setLoading(false);
      }
    };

    checkAuth();

    return () => {
      axios.interceptors.response.eject(interceptor);
    };
  }, []);

  const login = async (username, password) => {
    const res = await axios.post('/api/auth/login', { username, password });
    if (res.data.success) {
      localStorage.setItem('token', res.data.token);
      axios.defaults.headers.common['Authorization'] = `Bearer ${res.data.token}`;
      setUser(res.data.user);
      return true;
    }
    return false;
  };

  const setup = async (username, password, setupCode) => {
    const res = await axios.post('/api/auth/setup', { username, password, setup_code: setupCode });
    if (res.data.success) {
      localStorage.setItem('token', res.data.token);
      axios.defaults.headers.common['Authorization'] = `Bearer ${res.data.token}`;
      setUser(res.data.user);
      setSetupRequired(false);
      return true;
    }
    return false;
  };

  const logout = () => {
    axios.post('/api/auth/logout').catch(() => {}); // clears the cookie that loads media
    localStorage.removeItem('token');
    delete axios.defaults.headers.common['Authorization'];
    setUser(null);
  };

  const signOutEverywhere = async () => {
    await axios.post('/api/auth/sign-out-everywhere');
    logout();
  };

  return (
    <AuthContext.Provider value={{ user, loading, setupRequired, ssoConfigured, login, setup, logout, signOutEverywhere }}>
      {children}
    </AuthContext.Provider>
  );
};
