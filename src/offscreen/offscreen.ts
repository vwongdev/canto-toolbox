import { register as registerDictionary } from '../dictionary/offscreen-handler.js';
import { register as registerOcr } from '../ocr/offscreen.js';
import { register as registerOptimiser } from '../stats/offscreen-optimiser.js';

registerDictionary();
registerOcr();
registerOptimiser();
