const drissnowDbPool = require('./src/db');
require('dotenv').config();

const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');

const authRoutes = require('./src/routes/auth');
const authMiddleware = require('./src/middleware/auth');
const creditsRouter = require('./src/routes/credits');
const walletRoutes = require('./src/routes/wallet');
const featureRoutes = require('./src/routes/feature-api-routes');
const gameExplorerRoutes = require('./src/routes/game-explorer');
const { startCollatzWorker } = require('./src/services/collatz-worker');
const { startDrnMarketWorker } = require('./src/services/drn-market-worker');

const app = express();

app.use(helmet());

app.use(cors({
  origin: true,
  exposedHeaders: ['X-Player-Id']
}));

app.use(express.json({ limit: '10kb' }));

// ===============================
// AUTH API — PORT 3000
// ===============================
app.use('/api/auth', authRoutes);

// ===============================
// PROTECTED CREDITS API
// ===============================
app.use('/api/credits', authMiddleware, creditsRouter);
app.use('/api/wallet', authMiddleware, walletRoutes);

// ===============================
// FEATURES API
// ===============================
app.use('/api/features', featureRoutes);

// ===============================
// GAME EXPLORER API
// ===============================
app.use('/api/game-explorer', gameExplorerRoutes);

// ===============================
// HEALTH
// ===============================
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'DrissNow Backend',
    port: 3000
  });
});

// ===============================
// PRODUCTION FRONTEND
// ===============================
const CLIENT_DIST = path.join(__dirname, 'client', 'dist');

app.get('/health/db', async (req, res) => {
  try {
    const [rows] = await drissnowDbPool.query(
      'SELECT DATABASE() AS database_name, VERSION() AS database_version'
    );
    res.json({ status: 'ok', database: rows[0] });
  } catch (error) {
    console.error('Database health check failed:', error.message);
    res.status(503).json({ status: 'error', message: 'Database connection failed' });
  }
});

app.use(express.static(CLIENT_DIST));

app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

// ===============================
// START BACKEND
// ===============================
startCollatzWorker();
startDrnMarketWorker();

const PORT = Number(process.env.PORT) || 3000;


app.use(express.static(path.join(__dirname, 'client', 'dist')));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'client', 'dist', 'index.html'), err => {
    if (err) next(err);
  });
});




app.listen(PORT, '0.0.0.0', () => {
  console.log('======================================');
  console.log('DrissNow Backend API');
  console.log(`Listening: http://0.0.0.0:${PORT}`);
  console.log('Auth:     /api/auth');
  console.log('Credits:  /api/credits');
  console.log('Features: /api/features');
  console.log('Game Explorer: /api/game-explorer');
  console.log('======================================');
});
