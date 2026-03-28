const jwt = require('jsonwebtoken');
const supabase = require('../config/supabase');

// Verify Supabase Token
const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    
    // Validate the token against Supabase Auth
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token);
    
    if (authError || !authUser) {
      return res.status(401).json({ success: false, message: 'Invalid or expired identity' });
    }

    // Fetch fresh user from public.users
    const { data: user, error } = await supabase
      .from('users')
      .select('id, email, role, name')
      .eq('id', authUser.id)
      .single();

    if (error || !user) {
      return res.status(401).json({ success: false, message: 'User profile missing or sync delayed' });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }
};

// Role authorization middleware factory
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required role: ${roles.join(' or ')}`,
      });
    }
    next();
  };
};

module.exports = { verifyToken, authorizeRoles };
