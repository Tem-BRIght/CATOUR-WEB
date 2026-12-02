import { TourGuidePage } from './tour-guide-page';

describe('TourGuidePage', () => {
  let component: TourGuidePage;

  beforeEach(() => {
    component = new TourGuidePage(
      {
        isSuperAdmin: () => false,
        hasAccess: () => true,
      } as any,
      {} as any,
      { show: () => undefined } as any
    );
  });

  it('should prefer a real user profile name over a placeholder tourist label', () => {
    const resolved = (component as any).resolveTouristName(
      'Tourist (77xnHzrlesfxhkIQ6yhgi8sN82R2)',
      {
        name: { firstName: 'Ram', lastName: 'Manandeg' },
        firstName: 'Ram',
        lastName: 'Manandeg',
        email: 'ram@example.com',
      },
      '77xnHzrlesfxhkIQ6yhgi8sN82R2'
    );

    expect(resolved).toBe('Ram Manandeg');
  });

  it('should fall back to a neutral tourist label when the user profile is missing', () => {
    const resolved = (component as any).resolveTouristName(
      'Tourist (77xnHzrlesfxhkIQ6yhgi8sN82R2)',
      {},
      '77xnHzrlesfxhkIQ6yhgi8sN82R2'
    );

    expect(resolved).toBe('Tourist');
  });

  it('should replace a plain "Tourist" placeholder with the profile name', () => {
    // joinedPlaceholders in viewSlotSession inject name: 'Tourist' — the
    // old code only recognized the 'Tourist (uid)' form and showed the
    // placeholder instead of the tourist's real name.
    const resolved = (component as any).resolveTouristName(
      'Tourist',
      {
        name: { firstname: 'Ramil', surname: 'Manandeg' },
        email: 'rmanandeg30@gmail.com',
      },
      'uid-abc'
    );

    expect(resolved).toBe('Ramil Manandeg');
  });

  it('should keep a real name that happens to be in the roster', () => {
    const resolved = (component as any).resolveTouristName(
      'Juan Dela Cruz',
      { name: { firstname: 'Juan', surname: 'Dela Cruz' } },
      'uid-xyz'
    );

    expect(resolved).toBe('Juan Dela Cruz');
  });

  it('should normalize object-based names instead of stringifying as [object Object]', () => {
    const resolved = (component as any).resolveTouristName(
      '',
      {
        name: { firstName: 'Alice', lastName: 'Johnson' },
      },
      'uid-123'
    );

    expect(resolved).toBe('Alice Johnson');
  });

  it('should read the stored lowercase firstname/surname profile keys', () => {
    const resolved = (component as any).resolveTouristName(
      'Tourist (uid-456)',
      {
        name: { firstname: 'Ramil', surname: 'Manandeg' },
        firstname: 'Ramil',
        surname: 'Manandeg',
      },
      'uid-456'
    );

    expect(resolved).toBe('Ramil Manandeg');
  });

  it('should not inject a fake tourist row when the real tourist list is empty', async () => {
    (component as any).firebaseService = { getData: async () => null };

    await (component as any).viewTouristInfo({
      id: 'session-1',
      touristList: [],
      touristUids: [],
      cancelledUids: [],
      checkedInUids: [],
      status: 'On-going',
      rawStatus: 'On-going',
      email: '',
      guideName: 'Guide',
      tourTypeName: 'Food Tour',
      destinations: '',
      destination: '',
      tourDate: '2026-09-01',
      guideId: 'guide-1',
      startTime: '',
      endTime: '',
      duration: '',
      tourists: 0,
    } as any);

    expect((component as any).selectedTourist.touristList).toEqual([]);
  });

  it('should show the full destination list for the session tour type', async () => {
    (component as any).firebaseService = { getData: async () => null };
    (component as any).allTourTypes = [{ id: 'type-1', name: 'Special Tour', destinationIds: ['d1', 'd2', 'd3'] }];
    (component as any).destinationNamesById = new Map([
      ['d1', 'Ortigas Center'],
      ['d2', 'Greenhills'],
      ['d3', 'San Agustin'],
    ]);

    await (component as any).viewTouristInfo({
      id: 'session-5',
      tourTypeId: 'type-1',
      touristList: [],
      touristUids: [],
      cancelledUids: [],
      checkedInUids: [],
      status: 'On-going',
      rawStatus: 'On-going',
      email: '',
      guideName: 'Guide',
      tourTypeName: 'Special Tour',
      destinations: 'Ortigas Center',
      destination: 'Ortigas Center',
      tourDate: '2026-09-04',
      guideId: 'guide-1',
      startTime: '',
      endTime: '',
      duration: '',
      tourists: 0,
    } as any);

    const modal = (component as any).selectedTourist;
    expect(modal.destinations).toBe('Ortigas Center, Greenhills, San Agustin');
  });

  it('should count tourists from touristUids when the roster is empty', async () => {
    (component as any).firebaseService = { getData: async () => null };

    await (component as any).viewTouristInfo({
      id: 'session-2',
      touristList: [],
      touristUids: ['uid-a'],
      cancelledUids: [],
      checkedInUids: [],
      status: 'On-going',
      rawStatus: 'On-going',
      email: '',
      guideName: 'Guide',
      tourTypeName: 'Food Tour',
      destinations: '',
      destination: '',
      tourDate: '2026-09-01',
      guideId: 'guide-1',
      startTime: '',
      endTime: '',
      duration: '',
      tourists: 0,
    } as any);

    const modal = (component as any).selectedTourist;
    expect(modal.touristList.length).toBe(1);
    expect(modal.tourists).toBe(1);
  });

  it('should fall back to touristUids for the session tourist count', () => {
    const mapped = (component as any).mapSession({
      id: 'session-3',
      tourists: [],
      touristUids: ['uid-a', 'uid-b'],
      checkedInUids: [],
      status: 'pending',
      startTime: '2026-09-01T00:00:00.000Z',
    });

    expect(mapped.tourists).toBe(2);
  });

  it('should not double count when the roster is present', () => {
    const mapped = (component as any).mapSession({
      id: 'session-4',
      tourists: [{ uid: 'uid-a', name: 'A', status: 'Joined' }],
      touristUids: ['uid-a', 'uid-b'],
      checkedInUids: [],
      status: 'pending',
      startTime: '2026-09-01T00:00:00.000Z',
    });

    expect(mapped.tourists).toBe(1);
  });

  it('should merge slot joiners into a session with no tourist data for the modal', async () => {
    (component as any).firebaseService = { getData: async () => null };

    // Session doc exists (e.g. QR generated early) but the join's roster
    // sync failed — the slot is the only record of who joined. The session
    // sits in allSession so viewSlotSession finds it without Firestore calls.
    const session = {
      id: 'set-set1-slot1',
      touristList: [],
      touristUids: [],
      cancelledUids: [],
      checkedInUids: [],
      status: 'On-going',
      rawStatus: 'On-going',
      email: '',
      guideName: 'Guide',
      tourTypeName: 'Special Tour',
      destinations: '',
      destination: '',
      tourDate: '2026-09-04',
      guideId: 'guide-1',
      startTime: '',
      endTime: '',
      duration: '',
      tourists: 0,
    } as any;
    (component as any).allSession = [session];

    const slot = {
      sessionId: 'set-set1-slot1',
      joinedUserIds: ['uid-a'],
      guideName: 'Guide',
      tourTypeNames: 'Special Tour',
      date: '2026-09-04',
      startTime: '10:00',
      endTime: '11:00',
      duration: '1h',
      joinedTourists: 1,
      touristNames: [],
      cancelledNames: [],
      maxSpots: 10,
      availableSpots: 9,
      sessionCount: 1,
      cancelledUserIds: [],
      checkedInUids: [],
    } as any;

    await (component as any).viewSlotSession(slot);

    const modal = (component as any).selectedTourist;
    expect(modal.touristList.length).toBe(1);
    expect(modal.tourists).toBe(1);

    // Slot joiners only fill the modal when the session truly has no data.
    (component as any).allSession = [{ ...session, touristUids: ['uid-b'], tourists: 1 }];
    await (component as any).viewSlotSession({ ...slot, sessionId: 'set-set1-slot1' });
    const modalWithData = (component as any).selectedTourist;
    expect((modalWithData.touristUids || []).includes('uid-a')).toBe(false);
  });

  it('should derive cancelled uids from roster entries (latest per uid)', () => {
    const uids = (component as any).getRosterCancelledUids([
      { uid: 'uid-a', status: 'Cancelled', cancelledAt: '2026-09-08T10:00:00Z' },
      { uid: 'uid-b', status: 'Joined', joinedAt: '2026-09-08T09:00:00Z' },
    ]);
    expect(uids).toEqual(['uid-a']);
  });

  it('should not exclude a tourist who cancels then re-joins (latest entry Joined)', () => {
    // App-side cancellations only flip the roster entry, so the roster must
    // be treated as a cancellation source — but only for the LATEST entry.
    const rejoin = (component as any).getRosterCancelledUids([
      { uid: 'uid-a', status: 'Joined', joinedAt: '2026-09-08T09:00:00Z' },
      { uid: 'uid-a', status: 'Cancelled', cancelledAt: '2026-09-08T10:00:00Z' },
      { uid: 'uid-a', status: 'Joined', joinedAt: '2026-09-08T11:00:00Z' },
    ]);
    expect(rejoin).toEqual([]);
  });

  it('should count zero tourists when the roster marks the only entrant Cancelled', () => {
    const session = (component as any).mapSession({
      id: 's-cancelled',
      tourists: [{ uid: 'uid-a', name: 'A', status: 'Cancelled' }],
      touristUids: ['uid-a'],
    });
    expect(session.tourists).toBe(0);
  });

  it('should count only active tourists when the roster mixes Joined and Cancelled', () => {
    const session = (component as any).mapSession({
      id: 's-mixed',
      tourists: [
        { uid: 'uid-a', name: 'A', status: 'Joined' },
        { uid: 'uid-b', name: 'B', status: 'Cancelled' },
      ],
      touristUids: ['uid-a', 'uid-b'],
    });
    expect(session.tourists).toBe(1);
  });

  it('should show a re-joined tourist as Joined despite stale cancelledUids metadata', () => {
    // The app appends a fresh Joined entry on re-join and treats
    // cancelledUids as metadata only — the admin must do the same.
    const session = (component as any).mapSession({
      id: 's-rejoin',
      tourists: [
        { uid: 'uid-a', name: 'A', status: 'Cancelled', cancelledAt: '2026-09-08T10:00:00Z' },
        { uid: 'uid-a', name: 'A', status: 'Joined', joinedAt: '2026-09-08T11:00:00Z' },
      ],
      touristUids: ['uid-a'],
      cancelledUids: ['uid-a'],
    });
    expect(session.touristList.length).toBe(1);
    expect(session.touristList[0].status).toBe('Joined');
    expect(session.tourists).toBe(1);
  });

  it('should keep metadata-only cancellations when the roster has no active entry', () => {
    const session = (component as any).mapSession({
      id: 's-meta',
      tourists: [
        { uid: 'uid-a', name: 'A', status: 'Cancelled', cancelledAt: '2026-09-08T10:00:00Z' },
      ],
      touristUids: ['uid-a'],
      cancelledUids: ['uid-a'],
    });
    expect(session.touristList[0].status).toBe('Cancelled');
    expect(session.tourists).toBe(0);
  });

  it('should still exclude cancelledUids entries when the roster is absent', () => {
    const session = (component as any).mapSession({
      id: 's-noroster',
      tourists: [],
      touristUids: ['uid-a', 'uid-b'],
      cancelledUids: ['uid-b'],
    });
    expect(session.tourists).toBe(1);
  });

  it('should not let stale cancelled-uid arrays override an active roster entry', () => {
    // uid-a re-joined (latest Joined) — stale array entry ignored.
    // uid-b is actively joined and not in the array — not cancelled.
    // uid-c has no roster entry — array entry still counts.
    const uids = (component as any).getEffectiveCancelledUids(
      [
        { uid: 'uid-a', status: 'Cancelled', cancelledAt: '2026-09-08T10:00:00Z' },
        { uid: 'uid-a', status: 'Joined', joinedAt: '2026-09-08T11:00:00Z' },
        { uid: 'uid-b', status: 'Joined', joinedAt: '2026-09-08T09:00:00Z' },
      ],
      [['uid-a', 'uid-c']]
    );
    expect(uids).toEqual(['uid-c']);
  });
});
