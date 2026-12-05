import { decodePolyline, encodePolyline } from '../src/api/polyline';
import { trackFromValhalla, valhallaBody } from '../src/api/valhalla';
import { corridorFeatures, customModel, motorwayFactor, trackFromGraphHopper } from '../src/api/graphhopper';
import { approxOrder } from '../src/api/geocode';
import type { LatLng } from '../src/types';

const PTS: LatLng[] = [[41.878, -87.6298], [41.5, -88.08], [40.88, -88.63], [40.48, -88.99]];

describe('polyline6', () => {
  it('round-trips', () => {
    const back = decodePolyline(encodePolyline(PTS));
    back.forEach((p, k) => {
      expect(p[0]).toBeCloseTo(PTS[k][0], 5);
      expect(p[1]).toBeCloseTo(PTS[k][1], 5);
    });
  });
  it('decodes the reference example at precision 5', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  });
});

describe('Valhalla', () => {
  it('builds a request with graded highway use and pass-through points', () => {
    const b = valhallaBody({ pts: PTS, highways: 0.333, through: true }, { costing: 'auto' });
    expect(b.costing_options.auto).toEqual({ use_highways: 0.33 });
    expect(b.locations.map((l) => l.type)).toEqual(['break', 'through', 'through', 'break']);
  });
  it('passes truck dimensions for RVs', () => {
    const b = valhallaBody({ pts: PTS.slice(0, 2), highways: 1 }, { costing: 'truck', truck: { height: 3.8, width: 2.6, length: 11, weight: 10 } });
    expect(b.costing_options.truck).toMatchObject({ height: 3.8, weight: 10, use_highways: 1 });
  });
  it('parses legs, maneuvers and street names', () => {
    const tr = trackFromValhalla({
      trip: {
        legs: [
          { shape: encodePolyline(PTS.slice(0, 3)), maneuvers: [{ begin_shape_index: 0, end_shape_index: 1, time: 600, street_names: ['I 55', 'Stevenson Expressway'] }, { begin_shape_index: 1, end_shape_index: 2, time: 900, street_names: ['US 66'] }] },
          { shape: encodePolyline(PTS.slice(2)), maneuvers: [{ begin_shape_index: 0, end_shape_index: 1, time: 500, street_names: ['Historic Route 66'] }] },
        ],
      },
    });
    expect(tr.pts).toHaveLength(4);
    expect(tr.t[3]).toBeCloseTo(2000);
    expect(tr.cls.slice(0, 3)).toEqual(['interstate', 'us', 'historic']);
  });
});

describe('GraphHopper', () => {
  it('maps freeway preference to a motorway priority', () => {
    expect(motorwayFactor(1)).toBe(1);
    expect(motorwayFactor(0.5)).toBeCloseTo(0.25);
    expect(motorwayFactor(0)).toBeGreaterThan(0);
  });
  it('builds one valid rectangle per corridor segment', () => {
    const f = corridorFeatures(PTS, 12_000, 'h0_');
    expect(f).toHaveLength(3);
    for (const x of f) {
      const ring = x.geometry.coordinates[0];
      expect(ring).toHaveLength(5);
      expect(ring[0]).toEqual(ring[4]);
    }
  });
  it('prefers the corridor and penalises the interstate inside it', () => {
    const m = customModel({ pts: PTS, highways: 0.5, corridors: [PTS] }, false) as any;
    expect(m.areas.features).toHaveLength(3);
    const conds = m.priority.map((p: any) => p.if);
    expect(conds[0]).toContain('in_h0_0 || in_h0_1 || in_h0_2');
    expect(conds[0]).toContain('road_class == MOTORWAY');
    expect(conds[1]).toMatch(/^!\(/);
    expect(m.priority.find((p: any) => p.if === 'road_class == MOTORWAY').multiply_by).toBe('0.250');
  });
  it('omits areas without corridors, and adds curvature when asked', () => {
    const m = customModel({ pts: PTS, highways: 1 }, true) as any;
    expect(m.areas).toBeUndefined();
    expect(m.priority.some((p: any) => /curvature/.test(p.if))).toBe(true);
  });
  it('parses a path with road classes and refs', () => {
    const tr = trackFromGraphHopper({
      points: { coordinates: PTS.map(([a, b]) => [b, a]) },
      instructions: [
        { interval: [0, 1], time: 600000, street_name: 'Stevenson Expressway' },
        { interval: [1, 3], time: 1200000, street_name: 'Main St' },
      ],
      details: { road_class: [[0, 1, 'motorway'], [1, 3, 'primary']], street_ref: [[0, 1, 'I 55'], [1, 3, 'US 66']] },
    });
    expect(tr.cls.slice(0, 3)).toEqual(['interstate', 'us', 'us']);
    expect(tr.lbl[0]).toBe('I 55, Stevenson Expressway');
    expect(tr.t[3]).toBeCloseTo(1800);
  });
});

describe('approxOrder', () => {
  it('keeps the ends and untangles the middle', () => {
    const pts: LatLng[] = [[0, 0], [0, 3], [0, 1], [0, 2], [0, 4]];
    expect(approxOrder(pts)).toEqual([0, 2, 3, 1, 4]);
  });
});
