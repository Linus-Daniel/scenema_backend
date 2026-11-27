require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const { errorHandler } = require('./utils/errorHandler');
const origins = require('./config/origins');

const app = express();
if (process.env.TRUSTED_PROXY_CIDRS) app.set('trust proxy', process.env.TRUSTED_PROXY_CIDRS.split(',').map(value => value.trim()).filter(Boolean));



// Middleware
app.use(cors(origins));
app.use(helmet());
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Database connection
app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Routes
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/screenings', require('./routes/screenings'));
app.use('/api/rooms', require('./routes/roomAccess'));
app.use('/api/rooms', require('./routes/roomRoutes'));
app.use('/api/users', require('./routes/userRoutes'));

// Error handling
app.use(errorHandler);

module.exports = app;
