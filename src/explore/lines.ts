/**
 * What ELIAS says over the suit radio in free play, and the logs you can
 * recover from beacons, probes and shelters. Each key can hold several
 * variants; one is picked at random.
 */

export const ELIAS: Record<string, string[]> = {
  start: [
    'Morning, {name}. The Wren is on the ground beside you and the Asterion is holding orbit overhead. This world is ours to look at for as long as we like.',
  ],
  startHint: ['Try a pulse scan first. Press C and I’ll mark whatever is worth mining around you.'],
  scan: ['Pulse is back. I’ve marked the deposits; the icons fade in half a minute.', 'Scan complete. Anything bright is worth a look.'],
  firstMine: ['That’s it. Hold the beam on it until it gives up everything. Watch the heat gauge.'],
  firstDiscovery: ['Logged. Every new species goes to the Survey archive under your name, and the archive pays.'],
  discovery: ['Another one for the catalogue.', 'Logged and uploaded.', 'New to science. Well, new to us.', 'I’ve filed it. That one is going in the newsletter.'],
  rare: ['That’s rare earth. Don’t sell it cheap.', 'Anomaly shard. I don’t like how the gravimeter twitches near those.'],
  lowO2: ['Your oxygen is under a quarter, {name}. Press R to refill it from your pack, or get back to the Wren.'],
  noO2: ['You’re out of oxygen. Refill now, or get to the Wren!'],
  lowHazard: ['Hazard protection is failing. Lithium recharges it: press R. Or shelter in the Wren.'],
  hazardIntro: ['{label} out here: {temp}. Your suit will spend hazard protection just keeping you alive.'],
  mild: ['Mild out here: {temp}. Your suit barely has to work.'],
  breathable: ['You could breathe this air, if you trusted it. The suit will stop drawing on your oxygen.'],
  storm: ['Storm front coming in. Visibility is going to drop and the suit will work harder. Find cover or ride it out in the Wren.'],
  stormEnd: ['Storm’s passing.'],
  night: ['Sun’s down. Your lamp is on.'],
  predator: ['That one’s hunting you. Back off, or give it a burst of the beam to scare it.'],
  hurt: ['You’re hurt. Shields will come back if you get out of trouble.'],
  full: ['Your pack is full of {res}. Sell it at a station, use it, or upgrade the pack frame.'],
  board: ['Welcome aboard. W to throttle up, mouse to steer, E to land when you’re low.'],
  takeoff: ['Wheels up.', 'Off the ground.'],
  space: ['We’re out. The Asterion is marked on your HUD. Space toggles the cruise drive when you want to go somewhere far.'],
  entry: ['Entering the atmosphere of {world}.', 'Going down to {world}. Hold on.'],
  newWorld: ['First landing on {world}. I’ve logged it with the Survey.'],
  landed: ['Down safely.', 'Touchdown.'],
  dockAsterion: ['Welcome home. Fabricator’s warm, fuel lines are connected.'],
  dockStation: ['Docked. The trade terminal is yours.'],
  lowFuel: ['The Wren is running low on fuel. Hydrogen tops her up: split some water if you have it.'],
  hullLow: ['Hull is badly damaged. Iron will patch it: press R.'],
  giant: ['That’s a giant. No surface down there. Skim the top of the atmosphere and hold the left mouse to scoop hydrogen and helium-3.'],
  hostile: ['We can’t land there: {why}'],
  jump: ['Drive’s charged. Here we go.'],
  arrive: ['{system}. New stars. I’ve parked us above {world}.'],
  noCellFree: ['We need a jump cell. Open the pack with Tab, go to Refine and make one. The refiner runs on nothing out here.'],
  noCell: ['We need a jump cell. Twenty helium-3 and ten deuterium. Airless moons hold helium-3; deuterium is in the ice of frozen worlds.'],
  guideDone: ['That’s the whole field guide. Anything else is up to you, {name}. I’ll keep the coffee warm.'],
  died: ['You blacked out. I brought you back to the Wren; some of what you were carrying didn’t make it.'],
  wrenLost: ['The Wren is crippled. I’ve pulled you both back aboard the Asterion. Repairs are done, but part of the cargo is gone.'],
  upgrade: ['Installed. You’ll feel the difference.', 'Fitted and tested.'],
  pillar: ['That pillar is ringing in the gravimeter, {name}. A slow, steady chirp. The same shape as the signal from the Choir.'],
  water: ['Careful, the suit isn’t made for swimming. Oxygen drains faster under water.'],
};

export interface Log { title: string; who: string; text: string }

export const LOGS: Log[] = [
  { who: 'Survey beacon KR-114', title: 'Automated report', text: 'This beacon marks a survey site of the Kepler Reach Survey Authority. Coordinates of nearby sites follow.' },
  { who: 'Survey beacon KR-207', title: 'Automated report', text: 'Station keeping nominal. Gravimeter reports a periodic signal, period lengthening. Flagged for review. Review pending. Review pending.' },
  { who: 'Probe Halberd-9', title: 'Last telemetry', text: 'Descent nominal. Parachute nominal. Ground contact at seventeen metres a second. Well. That’s not nominal.' },
  { who: 'Dr. Ines Marrow', title: 'Field journal', text: 'Day forty. The grazers here move in perfect step with the pressure tides. I have stopped thinking of them as herds and started thinking of them as weather.' },
  { who: 'Shelter log', title: 'Occupant note', text: 'Whoever finds this: the filters are fresh, the heater works, and the coffee is terrible. Take what you need.' },
  { who: 'Pilot Teodor Vass', title: 'Recovered audio', text: 'Fuel’s low, but the view from the ridge was worth it. If anyone asks, I was surveying.' },
  { who: 'Survey beacon KR-031', title: 'Automated report', text: 'Pulsar timing residuals exceed tolerance on all monitored sources. Recommend recalibration. Recalibration did not help.' },
  { who: 'Chidi Okonkwo', title: 'Message, unsent', text: 'The dishes hear it too, Aino. Not in the pulsars. Between them. Something with a lot of mass is moving out there and it is not in any catalogue.' },
  { who: 'Probe Wicket-2', title: 'Sample log', text: 'Sample 4471: basalt, olivine, trace lithium salts. Sample 4472: same. Sample 4473: same. Requesting a more interesting planet.' },
  { who: 'Unknown', title: 'Scratched into the hull', text: 'THE PILLARS SING WHEN THE CHOIR DOES' },
  { who: 'Dr. Aino Varga', title: 'Observatory memo', text: 'If the resonance pillars are natural, they are the strangest geology in the Reach. If they are not natural, I would like very much to meet whoever made them.' },
  { who: 'Shelter log', title: 'Maintenance note', text: 'Replaced the seals after the storm season. Left spare lithium in the locker. Don’t tell the quartermaster.' },
];

export function pick(lines: string[], vars: Record<string, string> = {}): string {
  const t = lines[Math.floor(Math.random() * lines.length)] ?? '';
  return t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}
