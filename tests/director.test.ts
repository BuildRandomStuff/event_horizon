/**
 * The guided campaign: pressing the one action button again and again (and
 * picking the first answer when a choice comes up) plays the whole story to
 * its end, after which the game turns into free play.
 */
import { describe, expect, it } from 'vitest';
import { Game, letterLines, speakerName } from '../src/game/game';
import { newGameState } from '../src/game/state';
import { Director } from '../src/story/director';
import { CHAPTERS } from '../src/story/campaign';

/** Run the game until it's waiting for the player again, like the frame loop would. */
function settle(g: Game, d: Director) {
  for (let i = 0; i < 200000; i++) {
    d.tick();
    if (g.prompt) g.prompt.options[0].run();
    if (d.idle() && !g.prompt) break;
    g.update(0.25);
  }
}

describe('guided campaign', () => {
  const g = new Game();
  const d = new Director(g);
  const log: string[] = [];

  it('starts with the story spoken, not posted', () => {
    expect(g.campaign).toBe(true);
    expect(g.s.messages[0].read).toBe(true);
    expect(g.speech.some((s) => s.who === 'Director Mireille Abara')).toBe(true);
    expect(g.notices.length).toBe(0);
    expect(d.next()?.label).toBe('Take the command chair');
  });

  it('plays from start to finish with one button', async () => {
    let steps = 0, failures = 0;
    const seen = new Set<string>();
    while (!g.s.story.ended && steps < 400) {
      settle(g, d);
      const step = d.next();
      if (!step) { if (g.s.story.ended) break; settle(g, d); continue; }
      const r = d.run(step);
      log.push(`${g.s.story.chapter}: ${step.label}${r.ok ? '' : ` ✗ ${r.reason}`}`);
      if (!r.ok) failures++;
      seen.add(g.s.story.chapter);
      steps++;
    }
    settle(g, d);
    if (process.env.SHOW_STEPS) (await import("node:fs")).writeFileSync(process.env.SHOW_STEPS, log.join("\n"));
    expect(g.s.story.ended).toBe(true);
    expect(failures).toBeLessThan(4);
    expect(steps).toBeLessThan(150);
    expect(g.s.elias.alive).toBe(false);
    expect(g.s.story.completed).toEqual(CHAPTERS.map((c) => c.id));
    // The last chapter opens with ELIAS' final message, read aloud line by line.
    expect(g.s.elias.finalMessage).toBeTruthy();
    const first = g.s.elias.finalMessage!.split('\n').find((l) => l.trim())!.trim().slice(0, 20);
    expect(g.speech.some((s) => s.who === 'ELIAS (recording)' && s.text.startsWith(first.split(' ')[0]))).toBe(true);
  }, 120_000); // plays the whole story; slow CI machines need more than the default 5 s

  it('turns into free play at the end', () => {
    expect(g.s.mode).toBe('freeplay');
    expect(g.s.slot).toBe('campaign');
    expect(d.next()).toBeNull();
    expect(g.s.db.credits).toBeGreaterThanOrEqual(1_000_000);
  });
});

describe('free play', () => {
  it('starts with everything unlocked and no story', () => {
    const g = new Game(newGameState('Tester', 2479, 'freeplay'), true);
    expect(g.s.mode).toBe('freeplay');
    expect(g.s.slot).toBe('free');
    expect(g.s.story.ended).toBe(true);
    expect(g.s.messages.length).toBe(0);
    expect(g.s.db.credits).toBeGreaterThanOrEqual(1_000_000);
    expect(new Director(g).next()).toBeNull();
  });

  it('goes anywhere, lands anywhere with a surface, and never runs dry', () => {
    const g = new Game(newGameState('Tester', 2479, 'freeplay'), true);
    expect(g.teleport('anchor:veil-core').ok).toBe(true);
    expect(g.s.loc.systemId).toBe('anchor:veil-core');
    expect(g.teleport('anchor:pells-rest').ok).toBe(true);
    expect(g.s.loc.mode).toBe('orbit');
    const world = g.system.bodies.flatMap((b) => [b, ...b.moons]).find((b) => b.landable)!;
    expect(g.landNow(world.id).ok).toBe(true);
    expect(g.s.loc.mode).toBe('landed');
    g.s.ship.propellant.fusion = 0;
    g.fastForward(3600);
    expect(g.s.ship.propellant.fusion).toBeGreaterThan(0);
  });
});

describe('spoken letters', () => {
  it('splits letters into short lines and names the speaker', () => {
    expect(speakerName('Dr. Aino Varga, Varga Deep Field Observatory')).toBe('Dr. Aino Varga');
    expect(speakerName('Survey Director Mireille Abara')).toBe('Director Mireille Abara');
    const lines = letterLines('Dr. Hollis,\n\nThe Asterion is yours. Commission the ship. Calibrate the spectrometer at 1.4 GHz.\n\n— M. Abara');
    expect(lines[0].startsWith('Dr. Hollis, The Asterion')).toBe(true);
    expect(lines.join(' ')).toContain('1.4 GHz');
    expect(lines.join(' ')).not.toContain('Abara');
    for (const l of letterLines(CHAPTERS[2].intro.body)) expect(l.length).toBeLessThan(260);
  });
});
