import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';

dotenv.config();

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_secret';
const DAAS_API_KEY = process.env.DAAS_API_KEY || 'daas_fallback_key';



import { getAuth } from '../services/supabase-auth.js';
import { getDataStore } from '../database/data-store.js';

// Sign-in token verification middleware (Supabase Auth)
export const verifyAuthToken = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: "Access token missing. Please sign in." });
    }

    try {
        const decodedToken = await getAuth().verifyIdToken(token);
        req.authUser = decodedToken;
        next();
    } catch (error) {
        if (error?.code === 'auth/mfa-required') return res.status(401).json({ code: 'mfa-required', error: error.message });
        if (error?.code === 'auth/mfa-enrollment-required') return res.status(403).json({ code: 'mfa-enrollment-required', error: error.message });
        console.error("[Auth] Token verification failed:", error);
        return res.status(403).json({ error: "Invalid or expired session. Please sign in again." });
    }
};

// Admin role check using the stored user profile
export const requireAdmin = async (req, res, next) => {
    if (!req.authUser || !req.authUser.uid) {
        return res.status(401).json({ error: "Unauthorized. User identity not found." });
    }

    try {
        const userDoc = await getDataStore().collection("users").doc(req.authUser.uid).get();
        
        if (!userDoc.exists) {
            return res.status(403).json({ error: "Forbidden. User profile not found." });
        }

        const userData = userDoc.data();
        const role = userData.role ? userData.role.toLowerCase() : "";
        
        if (role !== "admin") {
            return res.status(403).json({ error: "Forbidden. Admin privileges required." });
        }

        next();
    } catch (error) {
        console.error("[Auth] Admin check failed:", error);
        return res.status(500).json({ error: "Internal server error during authorization check." });
    }
};


