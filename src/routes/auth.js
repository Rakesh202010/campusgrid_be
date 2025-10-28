import express from 'express';
import { login, logout, me, createAdmin } from '../controllers/authController.js';
import { verifyToken } from '../middleware/auth.js';

const router = express.Router();

/**
 * @route   POST /api/auth/login
 * @desc    Login for admin users
 * @access  Public
 */
router.post('/login', login);

/**
 * @route   POST /api/auth/logout
 * @desc    Logout (mainly client-side token removal)
 * @access  Public
 */
router.post('/logout', logout);

/**
 * @route   GET /api/auth/me
 * @desc    Get current admin user info
 * @access  Private
 */
router.get('/me', verifyToken, me);

/**
 * @route   POST /api/auth/create-admin
 * @desc    Create a new admin user (for initial setup)
 * @access  Public (should be protected in production or disabled after first user)
 */
router.post('/create-admin', createAdmin);

export default router;

