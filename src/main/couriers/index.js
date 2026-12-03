/*
 * Courier API adapters. Each adapter exports:
 *   id, name, nameAr, needsArea
 *   test(cfg)                    → { message }           cfg = { apiKey, allowOpen }
 *   areas(cfg)                   → [{ label, data }]      the courier's area list (data is what a shipment needs)
 *   createShipment(cfg, shipment) → { trackingNumber, id }
 *   trackStates(cfg, trackingNumbers) → [{ tracking, code, value, suggest } | { tracking, error }]   (optional)
 *                                  suggest: 'delivered' | 'returned' | null; the user confirms before anything is written
 * To add a courier, add a file next to bosta.js and list it here.
 */
'use strict';
const { t } = require('../../shared/i18n');

const ADAPTERS = [require('./bosta')];

const get = (id) => {
  const a = ADAPTERS.find((x) => x.id === id);
  if (!a) throw new Error(t('شركة الشحن دي مش مدعومة بالـ API لسه'));
  return a;
};
const list = () => ADAPTERS.map(({ id, name, nameAr }) => ({ id, name, nameAr }));

module.exports = { get, list };
