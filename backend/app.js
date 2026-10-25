const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const multer = require('multer');

const authRoutes = require('./routes/auth');
const petRoutes = require('./routes/pets');
const reportRoutes = require('./routes/reports');
const appointmentRoutes = require('./routes/appointments');
const vaccinationRoutes = require('./routes/vaccinations');
const adoptionRoutes = require('./routes/adoptions');
const donationRoutes = require('./routes/donations');
const nutritionRoutes = require('./routes/nutrition');
const ocrRoutes = require('./routes/ocr');
const aiRoutes = require('./routes/ai');
const adminRoutes = require('./routes/admin');

const app = express();

// ─── Security ────────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: '*', methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization'] }));

// ─── Body parsers ────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── Logging ─────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));

// ─── Health check ────────────────────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ status: 'OK', timestamp: new Date().toISOString() }));

// ─── Routes ──────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/pets', petRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/vets', require('./routes/vets'));
app.use('/api/vaccinations', vaccinationRoutes);
app.use('/api/adoptions', adoptionRoutes);
app.use('/api/donations', donationRoutes);
app.use('/api/nutrition', nutritionRoutes);
app.use('/api/ocr', ocrRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/admin', adminRoutes);

// ─── 404 ─────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

// ─── Error handler ───────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  // Upload problems (too large, wrong type) are the client's fault, not a server error.
  if (err instanceof multer.MulterError || err.message?.startsWith('Unsupported file type')) {
    return res.status(400).json({ success: false, message: err.message });
  }
  console.error(err.stack);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({ success: false, message: status < 500 ? err.message : 'Internal server error' });
});

module.exports = app;
