import { describe, expect, it } from 'vitest';
import { parseCaptureArgs } from '../../trailer/capture-args';

describe('the capture command line', () => {
  it('plays sessions D and M unless told otherwise, as v1 did', () => {
    expect(parseCaptureArgs([]).sessions).toEqual(['D', 'M']);
    expect(parseCaptureArgs(['--preview']).sessions).toEqual(['D', 'M']);
  });

  it('takes one session or a comma list of them, in the order given, so one run can hold several', () => {
    expect(parseCaptureArgs(['--session', 'N']).sessions).toEqual(['N']);
    expect(parseCaptureArgs(['--session=N,C']).sessions).toEqual(['N', 'C']);
    expect(parseCaptureArgs(['--session', 'C,N']).sessions).toEqual(['C', 'N']);
    expect(parseCaptureArgs(['--session', 'D,M,N,C']).sessions).toEqual(['D', 'M', 'N', 'C']);
  });

  it('refuses a session that does not exist, one named twice, and an empty list', () => {
    expect(() => parseCaptureArgs(['--session', 'X'])).toThrow(/--session/);
    expect(() => parseCaptureArgs(['--session', 'N,X'])).toThrow(/"X"/);
    expect(() => parseCaptureArgs(['--session', 'N,N'])).toThrow(/twice/);
    expect(() => parseCaptureArgs(['--session', ''])).toThrow(/--session/);
    expect(() => parseCaptureArgs(['--session', 'N,'])).toThrow(/--session/);
  });

  it('probes session M, whichever way round the flags come, and refuses to probe another', () => {
    expect(parseCaptureArgs(['--probe'])).toMatchObject({ probe: true, sessions: ['M'] });
    expect(parseCaptureArgs(['--session', 'M', '--probe']).sessions).toEqual(['M']);
    expect(parseCaptureArgs(['--probe', '--session', 'M']).sessions).toEqual(['M']);
    expect(() => parseCaptureArgs(['--probe', '--session', 'N'])).toThrow(/probe/);
    expect(() => parseCaptureArgs(['--session', 'N', '--probe'])).toThrow(/probe/);
  });

  it('keeps the other flags', () => {
    const o = parseCaptureArgs(['--preview', '--only', 'S5,S6a', '--skip-build', '--max-minutes=5']);
    expect(o).toMatchObject({ preview: true, skipBuild: true, maxMinutes: 5 });
    expect([...o.only!]).toEqual(['S5', 'S6a']);
    expect(() => parseCaptureArgs(['--nope'])).toThrow(/unknown argument/);
  });
});
