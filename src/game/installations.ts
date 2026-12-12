/**
 * Research installations: probes, rovers, surface stations and networks the
 * player deploys. Each is a programmable device with its own instruments.
 * Data they gather is buffered locally and only reaches the database when
 * the Asterion is in the same system or a relay is deployed there.
 */
import type { InstrumentType, Material } from '../ship/components';
import type { InstallationKind } from './state';

export interface InstallationDef {
  kind: InstallationKind;
  name: string;
  placement: 'orbit' | 'surface' | 'space';
  instruments: InstrumentType[];
  quality: number;
  aperture: number;
  cost: Partial<Record<Material, number>>;
  credits: number;
  usesProbe?: boolean;
  needsLander?: boolean;
  description: string;
}

export const INSTALLATIONS: InstallationDef[] = [
  { kind: 'probe', name: 'Orbital probe', placement: 'orbit', instruments: ['magnetometer', 'radiation', 'imaging', 'gravimeter'], quality: 0.55, aperture: 0.3, cost: {}, credits: 0, usesProbe: true, description: 'Launched from the probe magazine into a low orbit. Maps fields, radiation belts and gravity for as long as you like.' },
  { kind: 'rover', name: 'Surface rover', placement: 'surface', instruments: ['atmosphere', 'seismic', 'imaging', 'radiation'], quality: 0.6, aperture: 0.1, cost: { alloy: 25, electronics: 20, polymer: 10 }, credits: 120, needsLander: true, description: 'Six-wheeled science rover with a drill and a mass spectrometer. Can traverse to new sites.' },
  { kind: 'weather-station', name: 'Weather station', placement: 'surface', instruments: ['atmosphere'], quality: 0.7, aperture: 0, cost: { alloy: 10, electronics: 10 }, credits: 60, needsLander: true, description: 'Long-term pressure, temperature, wind and composition records.' },
  { kind: 'seismic-net', name: 'Seismic network', placement: 'surface', instruments: ['seismic'], quality: 0.8, aperture: 0, cost: { alloy: 12, electronics: 14 }, credits: 80, needsLander: true, description: 'Six geophones spread over 200 km. Locates quakes and images the interior with their waves.' },
  { kind: 'timing-array', name: 'Pulsar timing array', placement: 'surface', instruments: ['radio'], quality: 0.75, aperture: 60, cost: { alloy: 60, electronics: 45, polymer: 30 }, credits: 400, needsLander: true, description: 'Twelve 5-metre dishes phased as a 60 m equivalent aperture with a maser clock. A permanent node in your timing network.' },
  { kind: 'strain-monitor', name: 'Lattice strain monitor', placement: 'space', instruments: ['photometer'], quality: 0.7, aperture: 0.2, cost: { electronics: 40, ceramics: 30, 'rare-earths': 15 }, credits: 350, description: 'Two optical-lattice clocks on a 2 km tether. Records gravitational-wave strain directly — a crude, cold cousin of ELIAS’ lattice.' },
  { kind: 'relay', name: 'FTL data relay', placement: 'space', instruments: [], quality: 0, aperture: 0, cost: { electronics: 30, alloy: 20, 'rare-earths': 10 }, credits: 300, description: 'Micro-jump courier buoy. Forwards data from installations in this system to your database every few days.' },
  { kind: 'surface-lab', name: 'Surface laboratory', placement: 'surface', instruments: ['atmosphere', 'seismic', 'radiation', 'gravimeter'], quality: 0.85, aperture: 0, cost: { alloy: 80, electronics: 50, polymer: 40, ceramics: 20 }, credits: 600, needsLander: true, description: 'Pressurised field station. Analyses samples in situ and runs long programmes on a planet’s surface.' },
];

export const INSTALLATION_BY_KIND = new Map(INSTALLATIONS.map((d) => [d.kind, d]));
