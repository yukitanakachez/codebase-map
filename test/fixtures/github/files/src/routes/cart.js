import { Router } from 'express';
import { saveItem, listItems } from '../db/store.js';
import { totalPrice } from '../lib/price.js';

export const cartRouter = Router();

cartRouter.post('/items', (req, res) => {
  saveItem(req.body);
  res.status(201).json({ total: totalPrice(listItems()) });
});
