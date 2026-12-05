import { classifyName, shieldsIn, trackFromOrs } from '../src/routing/classify';

describe('classifyName', () => {
  it.each([
    ['Stevenson Expressway, I 55', 'interstate'],
    ['Interstate 40', 'interstate'],
    ['US 66', 'us'],
    ['U.S. Route 50', 'us'],
    ['Historic Route 66', 'historic'],
    ['Lincoln Highway', 'historic'],
    ['IL 53', 'state'],
    ['State Route 1', 'state'],
    ['Main Street', 'local'],
    ['', 'local'],
  ])('%s → %s', (name, cls) => expect(classifyName(name)).toBe(cls));

  it('uses the motorway flag for unnamed freeways', () => {
    expect(classifyName('', true)).toBe('interstate');
  });
});

describe('shieldsIn', () => {
  it('pulls every shield out of a combined name', () => {
    const s = shieldsIn('I 40;US 66;NM 333');
    expect(s.map((x) => `${x.kind}${x.num}`)).toEqual(['interstate40', 'us66', 'state333']);
  });
  it('marks Route 66 as historic', () => {
    expect(shieldsIn('Historic Route 66')[0]).toEqual({ kind: 'historic', num: '66' });
  });
});

describe('trackFromOrs', () => {
  it('spreads step durations over points and applies waycategory', () => {
    const tr = trackFromOrs({
      geometry: { coordinates: [[-88, 41], [-88, 41.01], [-88, 41.02], [-88, 41.03]] },
      properties: {
        segments: [{ steps: [
          { distance: 2200, duration: 100, name: 'Main St', way_points: [0, 2] },
          { distance: 1100, duration: 40, name: '-', way_points: [2, 3] },
        ] }],
        extras: { waycategory: { values: [[2, 3, 1]] } },
      },
    });
    expect(tr.t[2]).toBeCloseTo(100);
    expect(tr.t[3]).toBeCloseTo(140);
    expect(tr.cls.slice(0, 3)).toEqual(['local', 'local', 'interstate']);
    expect(tr.pts[0]).toEqual([41, -88]);
  });
});
