import express from 'express';
import { cartRouter } from './routes/cart.js';

export function startServer(port) {
  const app = express();
  app.use(express.json());
  app.use('/cart', cartRouter);
  return app.listen(port);
}
