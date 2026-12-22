import type { NowPlaying } from '@lyricroom/shared';
import type { Grade, RGB } from './grade.js';
import type { Face, Look, LookColours } from './look.js';

/**
 * The now-playing card (art mode: synced lyrics unavailable). Plain DOM over
 * the GL backdrop; written once per track, shown/hidden once per mode change.
 *
 * Set like a title card in the track's look: the title in the look's hero
 * face, case and tracking; the artist in its support face in the accent; the
 * album as a small tracked caps line under an accent rule. The cover sits
 * beside it (stacked in portrait) with a soft halo in the grade's glow.
 */
export class Card {
  private el = document.getElementById('card') as HTMLElement;
  private shown = false;
  private key = '';
  private lookKey = '';

  setTrack(track: NowPlaying | null, coverUrl: string | undefined): void {
    const key = `${track?.trackKey ?? ''}|${coverUrl ?? ''}`;
    if (key === this.key) return;
    this.key = key;
    this.el.replaceChildren();
    if (!track) return;
    const cover = document.createElement(coverUrl ? 'img' : 'div');
    cover.className = 'cover';
    if (coverUrl) (cover as HTMLImageElement).src = coverUrl;
    const line = (cls: string, text: string): HTMLElement => {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;
      return d;
    };
    const meta = document.createElement('div');
    meta.className = 'meta';
    const title = line('ct', track.title);
    // Long titles step down; a short one can stand big.
    const n = [...track.title].length;
    title.style.setProperty('--ct-size', `${Math.max(4.4, Math.min(9.5, 12.5 - n * 0.32)).toFixed(2)}vmin`);
    meta.append(line('cn', track.album ?? ''), document.createElement('hr'), title, line('ca', track.artist));
    this.el.append(cover, meta);
  }

  /** Type and colour from the look; cheap, but only rewritten when something changed. */
  setLook(look: Look, colours: LookColours, grade: Grade): void {
    const css = (c: RGB, a = 1): string => `rgba(${c.map((v) => Math.round(v * 255)).join(',')},${a})`;
    const face = (f: Face): [string, string, string, string, string] => [
      `"${f.family}", "Inter Variable", system-ui, sans-serif`,
      String(f.weight),
      f.italic ? 'italic' : 'normal',
      `${f.tracking}em`,
      f.case === 'upper' ? 'uppercase' : f.case === 'lower' ? 'lowercase' : f.case === 'title' ? 'capitalize' : 'none',
    ];
    const vars: Record<string, string> = {};
    const put = (p: string, f: Face): void => {
      const [fam, w, st, tr, tt] = face(f);
      vars[`--${p}-family`] = fam;
      vars[`--${p}-weight`] = w;
      vars[`--${p}-style`] = st;
      vars[`--${p}-tracking`] = tr;
      vars[`--${p}-case`] = tt;
    };
    put('hero', look.type.hero);
    put('sup', look.type.support);
    put('small', look.type.small);
    vars['--ink'] = css(colours.text);
    vars['--dim'] = css(colours.textDim, 0.85);
    vars['--accent'] = css(colours.accent);
    vars['--halo'] = css(colours.glow, 0.32);
    vars['--shade'] = css(grade.base, 0.7);
    const key = JSON.stringify(vars);
    if (key === this.lookKey) return;
    this.lookKey = key;
    for (const [k, v] of Object.entries(vars)) this.el.style.setProperty(k, v);
    this.el.dataset['family'] = look.family;
  }

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    if (on) {
      this.el.hidden = false;
      // Next frame so the opacity transition runs.
      requestAnimationFrame(() => this.el.classList.add('on'));
    } else {
      this.el.classList.remove('on');
      this.el.hidden = true;
    }
  }
}
