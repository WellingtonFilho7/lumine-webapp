import {
  getEnrollmentStatus,
  isMatriculated,
  isArchivedChild,
  filterChildrenForMainList,
  parseEnrollmentHistory,
  parseDocumentsReceived,
  parseParticipationDays,
  parseBoolean,
  normalizeYesNo,
  normalizeImageConsent,
  normalizeChild,
  normalizeRecord,
} from './childData';

describe('childData helpers', () => {
  test('resolves enrollment status including legacy mapping', () => {
    expect(getEnrollmentStatus({ enrollmentStatus: 'aprovado' })).toBe('aprovado');
    expect(getEnrollmentStatus({ status: 'active' })).toBe('matriculado');
    expect(getEnrollmentStatus({ status: 'inactive' })).toBe('inativo');
    expect(getEnrollmentStatus(null)).toBe('matriculado');
    expect(isMatriculated({ enrollmentStatus: 'matriculado' })).toBe(true);
    expect(isMatriculated({ enrollmentStatus: 'recusado' })).toBe(false);
  });

  test('treats inativo/desistente as archived and hides them from main list by default', () => {
    expect(isArchivedChild({ enrollmentStatus: 'inativo' })).toBe(true);
    expect(isArchivedChild({ enrollmentStatus: 'desistente' })).toBe(true);
    expect(isArchivedChild({ enrollmentStatus: 'matriculado' })).toBe(false);

    const children = [
      { id: '1', enrollmentStatus: 'matriculado' },
      { id: '2', enrollmentStatus: 'inativo' },
      { id: '3', enrollmentStatus: 'desistente' },
      { id: '4', enrollmentStatus: 'em_triagem' },
    ];

    const visibleDefault = filterChildrenForMainList(children);
    const visibleWithArchived = filterChildrenForMainList(children, { includeArchived: true });

    expect(visibleDefault.map(child => child.id)).toEqual(['1', '4']);
    expect(visibleWithArchived.map(child => child.id)).toEqual(['1', '2', '3', '4']);
  });

  test('parses history/docs/participation safely', () => {
    expect(parseEnrollmentHistory('[{"action":"x"}]')).toEqual([{ action: 'x' }]);
    expect(parseEnrollmentHistory('not-json')).toEqual([]);
    expect(parseDocumentsReceived('a| b |')).toEqual(['a', 'b']);
    expect(parseParticipationDays('seg|qua')).toEqual(['seg', 'qua']);
  });

  test('normalizes boolean and yes/no variants', () => {
    expect(parseBoolean('sim')).toBe(true);
    expect(parseBoolean('não')).toBe(false);
    expect(parseBoolean(null)).toBe(false);

    expect(normalizeYesNo('YES')).toBe('sim');
    expect(normalizeYesNo('0')).toBe('nao');
    expect(normalizeYesNo(undefined)).toBe('');
  });

  test('normalizes image consent variants', () => {
    expect(normalizeImageConsent(true)).toBe('comunicacao');
    expect(normalizeImageConsent('internal')).toBe('interno');
    expect(normalizeImageConsent('comunicação')).toBe('comunicacao');
    expect(normalizeImageConsent('não')).toBe('');
  });

  test('normalizes child and record structures', () => {
    const childResult = normalizeChild({
      id: 'c1',
      status: 'active',
      documentsReceived: 'doc1|doc2',
      enrollmentHistory: '',
      responsibilityTerm: 'sim',
      schoolCommuteAlone: 'yes',
    });

    expect(childResult.child.enrollmentStatus).toBe('matriculado');
    expect(childResult.child.documentsReceived).toEqual(['doc1', 'doc2']);
    expect(Array.isArray(childResult.child.enrollmentHistory)).toBe(true);
    expect(childResult.child.responsibilityTerm).toBe(true);
    expect(childResult.child.schoolCommuteAlone).toBe('sim');

    const recordResult = normalizeRecord({ id: 'r1', childId: 'c1' });
    expect(recordResult.record.childInternalId).toBe('c1');
    expect(recordResult.record.childId).toBe('c1');
  });
});
