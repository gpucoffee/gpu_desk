// All adapters, in display order.
import type { Adapter } from '../types.ts';
import { vastAdapter } from './vast.ts';
import { runpodAdapter } from './runpod.ts';
import { polymarketAdapter } from './polymarket.ts';
import { kalshiAdapter } from './kalshi.ts';
import { silicondataAdapter } from './silicondata.ts';
import { sfcomputeAdapter } from './sfcompute.ts';
import { lambdaAdapter } from './lambda.ts';
import { primeintellectAdapter } from './primeintellect.ts';

export const ADAPTERS: Adapter[] = [
  vastAdapter,
  runpodAdapter,
  polymarketAdapter,
  kalshiAdapter,
  silicondataAdapter,
  sfcomputeAdapter,
  lambdaAdapter,
  primeintellectAdapter,
];
