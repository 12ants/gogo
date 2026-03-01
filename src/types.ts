/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

export type Player = {
  id: string;
  x: number;
  y: number;
  angle: number;
  color: string;
  name: string;
  speed: number;
  score: number;
  deliveries: number;
  nitro: number;
  drifting: boolean;
  z?: number; // Height above ground
};

export type Package = {
  id: string;
  x: number;
  y: number;
  destX: number;
  destY: number;
  status: 'waiting' | 'picked_up';
  carrierId: string | null;
  value: number;
};
