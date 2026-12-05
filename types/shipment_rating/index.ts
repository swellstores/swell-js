import type { MakeCase } from '../utils.js';

import type { ShipmentRating, ShipmentService } from './snake.js';
import type { ShipmentRatingCamel, ShipmentServiceCamel } from './camel.js';

export type ShipmentRatingCase = MakeCase<ShipmentRating, ShipmentRatingCamel>;

export type {
  ShipmentRating,
  ShipmentService,
  ShipmentRatingCamel,
  ShipmentServiceCamel,
};
