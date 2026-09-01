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
});
