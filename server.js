require('dotenv').config();

const express = require('express');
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
// START BACKEND
// ===============================
startCollatzWorker();
startDrnMarketWorker();

const PORT = 3000;

app.listen(PORT, '127.0.0.1', () => {
  console.log('======================================');
  console.log('DrissNow Backend API');
  console.log(`Listening: http://127.0.0.1:${PORT}`);
  console.log('Auth:     /api/auth');
  console.log('Credits:  /api/credits');
  console.log('Features: /api/features');
  console.log('Game Explorer: /api/game-explorer');
  console.log('======================================');
});