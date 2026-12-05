import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { CalendarDays, ArrowLeft, Save, Trash2, ChevronDown, ChevronUp, Filter, CheckCircle, X, Clock, AlertTriangle } from 'lucide-react';
import { GlassCard } from '../../components/ui/GlassCard';
import { GradientButton } from '../../components/ui/GradientButton';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import { useEmployees } from '../../hooks/useEmployees';
import { useMonthlyAttendance, useBulkMarkLeaves, useLeaveSummary, useAttendanceReadiness } from '../../hooks/useAttendance';
import { listEmployeeLeaveRequests, reviewEmployeeLeaveRequest } from '../../services/leaveRequestService';
import { updateAttendanceCheckout, updateAttendanceCheckin } from '../../services/missedCheckoutService';
import { useAuth } from '../../context/AuthContext';
import { useTranslation } from '../../context/LanguageContext';
import { hasMinimumPlan } from '../../lib/plans';
import { companyService } from '../../services/companyService';
import { AdminCompanySwitcher } from '../../components/admin/AdminCompanySwitcher';
import type { AttendanceRecord } from '../../types';

type DayStatus = 'present' | 'leave' | 'half_day' | 'permission' | 'weekoff' | 'weekoff_halfday' | 'company_week_off';
// Admin only ever picks one of these 4 — Weekoff/Weekoff-Half are derived automatically,
// and Company Week Off days are locked entirely (see companyWeekOffDates).
type RawStatus = 'present' | 'leave' | 'half_day' | 'permission';

function getDaysInMonth(month: number, year: number): number {
  return new Date(year, month, 0).getDate();
}

function toRawStatus(status: DayStatus): RawStatus {
  if (status === 'weekoff') return 'leave';
  if (status === 'weekoff_halfday') return 'half_day';
  if (status === 'company_week_off') return 'present';
  return status;
}

// The monthly Weekoff is a single shared pool (default 2 half-day units = 1 day,
// or customizable via Company.weekoff_days_per_month e.g. 2 days = 4 units): a full-day
// leave costs 2 units, a half-day leave costs 1 unit. Whichever comes first
// chronologically draws from the pool first - no partial credit. This mirrors
// the backend's allocate_weekoff_pool() in attendance_service.py.
const DEFAULT_WEEKOFF_POOL_UNITS = 2;

interface ConvertedLeaveInfo {
  kind?: 'converted' | 'missed_punch';
  offsetFrom: string;
  reason: string;
  title?: string;
  footer?: string;
}

function computeDisplayStatuses(
  rawStatuses: Map<string, RawStatus>,
  joiningDate: string,
  poolUnits: number = DEFAULT_WEEKOFF_POOL_UNITS,
  missedPunchDates?: Set<string>
): {
  display: Map<string, DayStatus>;
  convertedDates: Map<string, ConvertedLeaveInfo>;
} {
  const combined: Array<{ date: string; kind: 'full' | 'half' }> = [];
  rawStatuses.forEach((st, d) => {
    if (joiningDate && d < joiningDate) return;
    if (st === 'leave') {
      // Missed punch penalties must deduct salary directly, never consume free weekoff pool
      if (missedPunchDates?.has(d)) return;
      combined.push({ date: d, kind: 'full' });
    } else if (st === 'half_day') {
      combined.push({ date: d, kind: 'half' });
    }
  });
  combined.sort((a, b) => a.date.localeCompare(b.date));

  const display = new Map<string, DayStatus>();
  const convertedDates = new Map<string, ConvertedLeaveInfo>();
  rawStatuses.forEach((st, d) => display.set(d, st));

  let remaining = poolUnits;
  let lastWeekoffHalfDate = '';

  combined.forEach(({ date: d, kind }) => {
    if (kind === 'full') {
      if (remaining >= 2) {
        display.set(d, 'weekoff');
        remaining -= 2;
      } else if (remaining === 1) {
        // 1 unit offsets half of this full-day leave -> converted to a half day
        display.set(d, 'half_day');
        const offsetDisplay = formatDisplayDate(lastWeekoffHalfDate) || 'previous Half Day';
        convertedDates.set(d, {
          offsetFrom: offsetDisplay,
          reason: `Full day leave converted to Half Day (0.5 day covered by balance Weekoff from ${offsetDisplay}. Only 0.5 day salary will be deducted).`,
        });
        remaining -= 1;
      } else {
        display.set(d, 'leave');
      }
    } else if (remaining >= 1) {
      display.set(d, 'weekoff_halfday');
      lastWeekoffHalfDate = d;
      remaining -= 1;
    } else {
      display.set(d, 'half_day');
    }
  });
  return { display, convertedDates };
}

function to24HourInput(timeStr?: string | null, fallback = '09:30'): string {
  if (!timeStr) return fallback;
  const trimmed = timeStr.trim();
  const match12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match12) {
    let h = parseInt(match12[1], 10);
    const m = match12[2];
    const period = match12[3].toUpperCase();
    if (period === 'PM' && h < 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${m}`;
  }
  const match24 = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)/);
  if (match24) {
    return `${String(parseInt(match24[1], 10)).padStart(2, '0')}:${match24[2]}`;
  }
  return fallback;
}

function extractApiErrorMessage(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (Array.isArray(data) && data.length > 0) return String(data[0]);
  if (typeof data === 'string' && data.trim()) return data;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj.detail === 'string') return obj.detail;
    if (typeof obj.error === 'string') return obj.error;
    if (Array.isArray(obj.non_field_errors) && obj.non_field_errors.length > 0) {
      return String(obj.non_field_errors[0]);
    }
  }
  return fallback;
}

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const [y, m, d] = parts;
    return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
  }
  return dateStr;
}

export function AttendancePage() {
  const { user } = useAuth();
  const { t, monthNames, getMonthName } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialParamsApplied = useRef(false);
  const queryClient = useQueryClient();
  const canViewReports = hasMinimumPlan(user, 'professional');
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [selectedEmployee, setSelectedEmployee] = useState<number>(0);
  const [dayStatuses, setDayStatuses] = useState<Map<string, RawStatus>>(new Map());
  const [biometricMap, setBiometricMap] = useState<Map<string, AttendanceRecord>>(new Map());
  // Dates the backend reports as the company's standing weekly off (e.g. every Sunday) —
  // always free, locked from editing, sourced straight from the server (source of truth).
  const [companyWeekOffDates, setCompanyWeekOffDates] = useState<Set<string>>(new Set());
  const [showBiometricTimesheet, setShowBiometricTimesheet] = useState<boolean>(false);
  const [leaveActionBusy, setLeaveActionBusy] = useState<number | null>(null);
  const [editingCheckoutDate, setEditingCheckoutDate] = useState<string | null>(null);
  const [checkoutTimeInput, setCheckoutTimeInput] = useState('');
  const [checkoutActionBusy, setCheckoutActionBusy] = useState(false);
  const [editingCheckinDate, setEditingCheckinDate] = useState<string | null>(null);
  const [checkinTimeInput, setCheckinTimeInput] = useState('');
  const [checkinActionBusy, setCheckinActionBusy] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const [quotaWarning, setQuotaWarning] = useState('');
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [activeMobileNotice, setActiveMobileNotice] = useState<ConvertedLeaveInfo | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const isLongPressActiveRef = useRef<boolean>(false);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
      }
    };
  }, []);

  const handleTouchStart = (dateStr: string) => {
    isLongPressActiveRef.current = false;
    const notice = convertedDates.get(dateStr) || missedPunchNotices.get(dateStr);
    if (!notice) return;

    longPressTimerRef.current = window.setTimeout(() => {
      isLongPressActiveRef.current = true;
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try { navigator.vibrate(40); } catch { /* ignore */ }
      }
      setActiveMobileNotice(notice);
    }, 450);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartPosRef.current && e.touches && e.touches[0]) {
      const dx = Math.abs(e.touches[0].clientX - touchStartPosRef.current.x);
      const dy = Math.abs(e.touches[0].clientY - touchStartPosRef.current.y);
      if (dx > 8 || dy > 8) {
        if (longPressTimerRef.current) {
          window.clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = null;
        }
      }
    }
  };

  const handleTouchEnd = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  const [reportFilter, setReportFilter] = useState<'all' | 'leaves' | 'deductions'>('all');

  const { data: company } = useQuery({
    queryKey: ['company'],
    queryFn: () => companyService.get().then((r) => r.data),
    enabled: !!user,
  });
  const permissionAllowance = company?.permission_days_per_month ?? 3;
  const weekoffAllowance = company?.weekoff_days_per_month ?? 1;
  const weekoffPoolUnits = weekoffAllowance * 2;

  // 'all' (not just active) so a deactivated employee's historical attendance stays
  // reachable here - same as how a deactivated employee's past salary slips still
  // show up in the Salary Slips list rather than disappearing on deactivation.
  const { data: empData, isLoading: empLoading } = useEmployees(1, undefined, undefined, undefined, 200, 'all');
  const employees = empData?.items || [];
  const selectedEmp = employees.find((employee) => employee.id === selectedEmployee);
  const joiningDate = selectedEmp?.date_of_joining || '';
  const totalDays = getDaysInMonth(month, year);
  const beforeJoiningMonth = Boolean(joiningDate && formatDate(year, month, totalDays) < joiningDate);
  const firstActiveDay = joiningDate && joiningDate.slice(0, 7) === formatDate(year, month, 1).slice(0, 7)
    ? Number(joiningDate.slice(8, 10)) : 1;
  const activeDays = beforeJoiningMonth ? 0 : totalDays - firstActiveDay + 1;

  const { data: attendance, isLoading: attLoading, refetch: refetchAttendance } = useMonthlyAttendance(
    selectedEmployee, month, year, !beforeJoiningMonth
  );
  const { data: leaveSummary, isLoading: summaryLoading, refetch: refetchSummary } = useLeaveSummary(month, year);
  const { data: readiness, refetch: refetchReadiness } = useAttendanceReadiness(month, year);
  const notJoinedCount = readiness?.filter((item) => !item.eligible).length || 0;
  const bulkMark = useBulkMarkLeaves();

  // Load leave requests for quick review and synchronization
  const { data: leaveRequestsData, refetch: refetchLeaveRequests } = useQuery({
    queryKey: ['employee-leave-requests'],
    queryFn: listEmployeeLeaveRequests,
    enabled: !!user,
  });

  // Filter pending requests for the selected employee
  const pendingRequestsForEmp = useMemo(() => {
    if (!selectedEmp || !leaveRequestsData) return [];
    return leaveRequestsData.filter((lr) => {
      if (lr.status !== 'PENDING') return false;
      const matchesId = lr.employee_id && lr.employee_id === selectedEmployee;
      const matchesCode =
        selectedEmp.employee_code &&
        lr.emp_id?.trim().toLowerCase() === selectedEmp.employee_code.trim().toLowerCase();
      const matchesName =
        selectedEmp.full_name &&
        lr.employee_name?.trim().toLowerCase() === selectedEmp.full_name.trim().toLowerCase();
      return matchesId || matchesCode || matchesName;
    });
  }, [leaveRequestsData, selectedEmployee, selectedEmp]);

  // Handle URL query parameters (?employee_id=...&code=...&month=...&year=...)
  useEffect(() => {
    const paramMonth = searchParams.get('month');
    if (paramMonth) {
      const m = parseInt(paramMonth, 10);
      if (m >= 1 && m <= 12 && m !== month) setMonth(m);
    }
    const paramYear = searchParams.get('year');
    if (paramYear) {
      const y = parseInt(paramYear, 10);
      if (y >= 2000 && y <= 2100 && y !== year) setYear(y);
    }
  }, [searchParams]);

  useEffect(() => {
    const paramEmpId = searchParams.get('employee_id');
    const paramCode = searchParams.get('code') || searchParams.get('emp_id');
    const paramName = searchParams.get('name') || searchParams.get('employee_name');

    if (!paramEmpId && !paramCode && !paramName) return;
    if (!employees || employees.length === 0) return;
    if (initialParamsApplied.current) return;

    let matchedEmp: (typeof employees)[0] | undefined;

    if (paramEmpId) {
      const numId = parseInt(paramEmpId, 10);
      if (!isNaN(numId)) {
        matchedEmp = employees.find((e) => e.id === numId);
      }
    }
    if (!matchedEmp && paramCode) {
      const cleanCode = paramCode.trim().toLowerCase();
      matchedEmp = employees.find(
        (e) => (e.employee_code || '').trim().toLowerCase() === cleanCode
      );
    }
    if (!matchedEmp && paramName) {
      const cleanName = paramName.trim().toLowerCase();
      matchedEmp = employees.find(
        (e) => (e.full_name || '').trim().toLowerCase() === cleanName
      );
    }

    if (matchedEmp) {
      setSelectedEmployee(matchedEmp.id);
      initialParamsApplied.current = true;
    }
  }, [searchParams, employees]);

  const handleEmployeeChange = (empId: number) => {
    initialParamsApplied.current = true;
    setSelectedEmployee(empId);
    setSuccess('');
    setError('');
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('code');
      next.delete('emp_id');
      next.delete('name');
      next.delete('employee_name');
      next.delete('leave_request');
      next.delete('checkout_id');
      next.delete('checkin_id');
      next.delete('checkin_date');
      if (empId > 0) {
        next.set('employee_id', String(empId));
      } else {
        next.delete('employee_id');
      }
      return next;
    }, { replace: true });
  };

  // Arriving from a "Missed punch-out" notification (?checkout_id=...) - open the
  // Biometric Timesheet (collapsed by default) and jump straight into the
  // "Set Out Time" editor for that exact record, instead of just landing on the
  // employee's calendar and leaving HR to find it themselves.
  useEffect(() => {
    const paramCheckoutId = searchParams.get('checkout_id');
    if (paramCheckoutId) {
      const numId = parseInt(paramCheckoutId, 10);
      if (!isNaN(numId)) {
        setShowBiometricTimesheet(true);
        for (const [d, rec] of biometricMap.entries()) {
          if (rec.bio_record_id === numId) {
            setEditingCheckoutDate(d);
            setCheckoutTimeInput(to24HourInput(rec.check_out, '18:30'));
            break;
          }
        }
      }
    }
    const paramCheckinId = searchParams.get('checkin_id');
    const paramCheckinDate = searchParams.get('checkin_date');
    if (paramCheckinDate) {
      setShowBiometricTimesheet(true);
      setEditingCheckinDate(paramCheckinDate);
      setCheckinTimeInput('09:30');
    } else if (paramCheckinId) {
      const numId = parseInt(paramCheckinId, 10);
      if (!isNaN(numId)) {
        setShowBiometricTimesheet(true);
        for (const [d, rec] of biometricMap.entries()) {
          if (rec.bio_record_id === numId) {
            setEditingCheckinDate(d);
            setCheckinTimeInput(to24HourInput(rec.check_in, '09:30'));
            break;
          }
        }
      }
    }
  }, [searchParams, biometricMap]);

  // Listen for global attendance updates (from modal or another tab) to refresh real-time without reloading
  useEffect(() => {
    const handleAttendanceUpdated = () => {
      refetchAttendance();
      refetchSummary();
      refetchReadiness();
      refetchLeaveRequests();
    };
    window.addEventListener('attendance_updated', handleAttendanceUpdated);
    return () => {
      window.removeEventListener('attendance_updated', handleAttendanceUpdated);
    };
  }, [refetchAttendance, refetchSummary, refetchReadiness, refetchLeaveRequests]);

  // Review pending leave requests directly from the attendance calendar
  const handlePageLeaveDecision = async (reqId: number, action: 'APPROVED' | 'REJECTED') => {
    setLeaveActionBusy(reqId);
    setError('');
    try {
      await reviewEmployeeLeaveRequest(reqId, action);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attendance'] }),
        queryClient.invalidateQueries({ queryKey: ['leave-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-readiness'] }),
        queryClient.invalidateQueries({ queryKey: ['employee-leave-requests'] }),
        queryClient.invalidateQueries({ queryKey: ['salary-slips'] }),
        queryClient.invalidateQueries({ queryKey: ['salary-slips-for-period'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['payroll-summary'] }),
      ]);
      await refetchAttendance();
      await refetchLeaveRequests();
      setSuccess(`Leave request ${action === 'APPROVED' ? 'approved' : 'rejected'} successfully. Attendance updated.`);
    } catch {
      setError('Unable to update leave request. Please try again.');
    } finally {
      setLeaveActionBusy(null);
    }
  };

  // HR correcting or adding a check-in time directly from the Biometric Timesheet
  const handleSaveCheckinTime = async (dateStr: string, bioRecordId?: number | null) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkinTimeInput)) {
      setError('Enter the check-in time in HH:MM (24-hour) format.');
      return;
    }
    setCheckinActionBusy(true);
    setError('');
    try {
      await updateAttendanceCheckin(
        bioRecordId || null,
        checkinTimeInput,
        selectedEmployee,
        dateStr
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attendance'] }),
        queryClient.invalidateQueries({ queryKey: ['leave-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-readiness'] }),
      ]);
      await refetchAttendance();
      await refetchSummary();
      await refetchReadiness();
      setEditingCheckinDate(null);
      setSuccess('Check-in time updated.');
    } catch (err: unknown) {
      setError(extractApiErrorMessage(err, 'Unable to update check-in time. Please try again.'));
    } finally {
      setCheckinActionBusy(false);
    }
  };

  // HR correcting a forgotten punch-out directly from the Biometric Timesheet
  const handleSaveCheckoutTime = async (dateStr: string, bioRecordId?: number | null) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkoutTimeInput)) {
      setError('Enter the check-out time in HH:MM (24-hour) format.');
      return;
    }
    setCheckoutActionBusy(true);
    setError('');
    try {
      await updateAttendanceCheckout(
        bioRecordId || null,
        checkoutTimeInput,
        selectedEmployee,
        dateStr
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attendance'] }),
        queryClient.invalidateQueries({ queryKey: ['leave-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-readiness'] }),
      ]);
      await refetchAttendance();
      await refetchSummary();
      await refetchReadiness();
      setEditingCheckoutDate(null);
      setSuccess('Check-out time updated.');
    } catch (err: unknown) {
      setError(extractApiErrorMessage(err, 'Unable to update check-out time. Please try again.'));
    } finally {
      setCheckoutActionBusy(false);
    }
  };

  // Sync attendance data and biometric records from server to local state whenever query completes
  useEffect(() => {
    if (attendance && attendance.length > 0) {
      const statuses = new Map<string, RawStatus>();
      const bioMap = new Map<string, AttendanceRecord>();
      const weekOffDates = new Set<string>();
      const weekoffHalfCount = attendance.filter((a) => (a.status as unknown as string) === 'weekoff_halfday').length;

      attendance.forEach((a) => {
        let raw = toRawStatus(a.status as DayStatus);
        // If exactly 1 weekoff_halfday exists and this date is a half_day, it was a full leave converted to half day
        if (a.status === 'half_day' && weekoffHalfCount === 1) {
          raw = 'leave';
        }
        statuses.set(a.date, raw);
        bioMap.set(a.date, a);
        if ((a.status as unknown as string) === 'company_week_off') weekOffDates.add(a.date);
      });
      setDayStatuses(statuses);
      setBiometricMap(bioMap);
      setCompanyWeekOffDates(weekOffDates);
    } else {
      setDayStatuses(new Map());
      setBiometricMap(new Map());
      setCompanyWeekOffDates(new Set());
    }
  }, [attendance, selectedEmployee, month, year]);

  // Auto-dismiss success notification after 4 seconds
  useEffect(() => {
    if (!success) return;
    const timer = setTimeout(() => {
      setSuccess('');
    }, 4000);
    return () => clearTimeout(timer);
  }, [success]);

  // Auto-dismiss error notification after 5 seconds
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => {
      setError('');
    }, 5000);
    return () => clearTimeout(timer);
  }, [error]);

  // Cycle: present → leave → half_day → permission → present.
  // Weekoff / Weekoff Half are derived automatically (see computeDisplayStatuses) —
  // the employee's first leave/month and first 2 half-days/month are free.
  const cycleStatus = (dateStr: string) => {
    if (joiningDate && dateStr < joiningDate) return;
    if (companyWeekOffDates.has(dateStr)) return;
    setSuccess('');
    setError('');

    setDayStatuses((prev) => {
      const next = new Map(prev);
      const current = next.get(dateStr) || 'present';
      if (current === 'present') {
        next.set(dateStr, 'leave');
      } else if (current === 'leave') {
        next.set(dateStr, 'half_day');
      } else if (current === 'half_day') {
        next.set(dateStr, 'permission');
      } else {
        next.set(dateStr, 'present');
      }
      return next;
    });
  };

  const missedPunchNotices = useMemo(() => {
    const map = new Map<string, ConvertedLeaveInfo>();
    biometricMap.forEach((rec, dateStr) => {
      if (rec.missed_punch_type && dayStatuses.get(dateStr) === 'leave') {
        const isOut = rec.missed_punch_type === 'missed_checkout';
        const reason = rec.missed_punch_reason || (
          isOut
            ? 'Employee did not punch out on this date, so leave was consumed (salary deducted).'
            : 'Employee did not punch in on this date, so leave was consumed (salary deducted).'
        );
        map.set(dateStr, {
          kind: 'missed_punch',
          offsetFrom: formatDisplayDate(dateStr),
          title: isOut ? '⚠️ Missed Punch-Out — Absent' : '⚠️ Missed Punch-In — Absent',
          reason,
          footer: '⚡ 1.0 day salary will be deducted.',
        });
      }
    });
    return map;
  }, [biometricMap, dayStatuses]);

  const { display: displayStatuses, convertedDates } = useMemo(() => {
    const missedSet = new Set<string>(missedPunchNotices.keys());
    const { display: base, convertedDates: cDates } = computeDisplayStatuses(
      dayStatuses, joiningDate, weekoffPoolUnits, missedSet
    );
    // Company weekly-off days always win over the derived Leave/Weekoff display.
    companyWeekOffDates.forEach((d) => base.set(d, 'company_week_off'));
    return { display: base, convertedDates: cDates };
  }, [dayStatuses, joiningDate, companyWeekOffDates, weekoffPoolUnits, missedPunchNotices]);

  // Warn when a Half Day won't be free because a full-day Weekoff already used up the
  // shared monthly pool (1 full day = 2 units, same pool as Weekoff Halfday).
  useEffect(() => {
    const hasFullWeekoff = Array.from(displayStatuses.values()).some((s) => s === 'weekoff');
    const hasDeductingHalfDay = Array.from(displayStatuses.values()).some((s) => s === 'half_day');
    setQuotaWarning(
      hasFullWeekoff && hasDeductingHalfDay
        ? 'This employee already used their monthly Weekoff (full day) this month, so the Half Day marked below is not free — it will deduct 0.5 day salary.'
        : ''
    );
  }, [displayStatuses]);

  const handleSave = () => {
    if (!selectedEmployee) {
      setError('Please select an employee.');
      return;
    }
    if (beforeJoiningMonth) {
      setError(`${selectedEmp?.full_name} joined on ${formatDisplayDate(joiningDate)}. Attendance cannot be saved for ${getMonthName(month)} ${year}.`);
      return;
    }
    setError('');
    setSuccess('');

    const leaveDatesList: string[] = [];
    const halfDayDatesList: string[] = [];
    const permissionDatesList: string[] = [];
    dayStatuses.forEach((status, dateStr) => {
      if (joiningDate && dateStr < joiningDate) return;
      if (status === 'leave') leaveDatesList.push(dateStr);
      else if (status === 'half_day') halfDayDatesList.push(dateStr);
      else if (status === 'permission') permissionDatesList.push(dateStr);
    });

    bulkMark.mutate(
      {
        employee_id: selectedEmployee,
        month,
        year,
        leave_dates: leaveDatesList,
        half_day_dates: halfDayDatesList,
        permission_dates: permissionDatesList,
      },
      {
        onSuccess: () => {
          const parts = [];
          if (leaveDatesList.length) parts.push(`${leaveDatesList.length} leave`);
          if (halfDayDatesList.length) parts.push(`${halfDayDatesList.length} half day`);
          if (permissionDatesList.length) parts.push(`${permissionDatesList.length} permission`);
          const summaryStr = parts.length ? parts.join(', ') : 'all present';
          setSuccess(
            `Attendance saved successfully (${summaryStr}) for ${getMonthName(month)} ${year}.`
          );
        },
        onError: (err: any) => {
          const data = err?.response?.data;
          let msg = 'Failed to save attendance.';
          if (typeof data?.detail === 'string') {
            msg = data.detail;
          } else if (Array.isArray(data?.non_field_errors) && data.non_field_errors.length) {
            msg = String(data.non_field_errors[0]);
          } else if (typeof data === 'string') {
            msg = data;
          } else if (data && typeof data === 'object') {
            const firstKey = Object.keys(data)[0];
            const val = data[firstKey];
            if (Array.isArray(val) && val.length) msg = `${firstKey}: ${val[0]}`;
            else if (typeof val === 'string') msg = val;
          }
          setError(msg);
        },
      }
    );
  };

  const clearAll = () => {
    setDayStatuses(new Map());
    setSuccess('');
    setError('');
  };

  // Count stats
  let leaveCount = 0;
  let halfDayCount = 0;
  let permissionCount = 0;
  let weekoffCount = 0;
  let weekoffHalfdayCount = 0;
  let companyWeekOffCount = 0;
  displayStatuses.forEach((status, dateStr) => {
    if (joiningDate && dateStr < joiningDate) return;
    if (status === 'leave') leaveCount++;
    else if (status === 'half_day') halfDayCount++;
    else if (status === 'permission') permissionCount++;
    else if (status === 'weekoff') weekoffCount++;
    else if (status === 'weekoff_halfday') weekoffHalfdayCount++;
    else if (status === 'company_week_off') companyWeekOffCount++;
  });
  const presentCount = activeDays - leaveCount - halfDayCount - permissionCount - weekoffCount - weekoffHalfdayCount - companyWeekOffCount;

  // Biometric statistics
  let totalDurationHours = 0;
  let lateArrivalsCount = 0;
  let bioPunchDaysCount = 0;
  biometricMap.forEach((rec, dStr) => {
    if (joiningDate && dStr < joiningDate) return;
    if (rec.duration_hours) totalDurationHours += rec.duration_hours;
    if (rec.is_late) lateArrivalsCount++;
    if (rec.check_in) bioPunchDaysCount++;
  });

  const isSelectedEmpJoiningMonth = Boolean(
    joiningDate &&
    joiningDate.slice(0, 7) === formatDate(year, month, 1).slice(0, 7) &&
    firstActiveDay > 1
  );

  const estimatedSalary = (() => {
    if (!selectedEmp) return 0;
    const fullGross = Number(selectedEmp.basic_salary || 0) +
      Number(selectedEmp.hra || 0) +
      Number(selectedEmp.conveyance_allowance || 0) +
      Number(selectedEmp.medical_allowance || 0) +
      Number(selectedEmp.special_allowance || 0);

    const fullDeductions = Number(selectedEmp.pf_deduction || 0) +
      Number(selectedEmp.professional_tax || 0) +
      Number(selectedEmp.tds || 0) +
      Number(selectedEmp.esi || 0);

    const proration = isSelectedEmpJoiningMonth ? (activeDays / totalDays) : 1.0;

    const proratedGross = Math.round(fullGross * proration * 100) / 100;
    const proratedDeductions = Math.round(fullDeductions * proration * 100) / 100;

    const excessPermissions = Math.max(0, permissionCount - permissionAllowance);
    const effectiveLeaves = leaveCount + (halfDayCount * 0.5) + (excessPermissions * 1.0);
    const perDayRate = totalDays > 0 ? fullGross / totalDays : 0;
    const leaveDeduction = Math.round(effectiveLeaves * perDayRate * 100) / 100;

    return Math.max(0, Math.round((proratedGross - proratedDeductions - leaveDeduction) * 100) / 100);
  })();

  // Filtered leave summary
  const filteredSummary = (leaveSummary || []).filter((s) => {
    if (reportFilter === 'leaves') {
      return (
        s.leave_days > 0 ||
        (s.half_day_days || 0) > 0 ||
        (s.permission_days || 0) > 0 ||
        (s.weekoff_halfday_days || 0) > 0
      );
    }
    if (reportFilter === 'deductions') return s.leave_deduction > 0;
    return true;
  });

  // Calculate totals for report footer
  const totalEmployeesCount = filteredSummary.length;
  const totalLeavesSum = filteredSummary.reduce((acc, curr) => acc + curr.leave_days, 0);
  const totalHalfDaysSum = filteredSummary.reduce((acc, curr) => acc + (curr.half_day_days || 0), 0);
  const totalPermissionsSum = filteredSummary.reduce((acc, curr) => acc + (curr.permission_days || 0), 0);
  const totalWeekoffHalfSum = filteredSummary.reduce((acc, curr) => acc + (curr.weekoff_halfday_days || 0), 0);
  const totalCompanyWeekOffSum = filteredSummary.reduce((acc, curr) => acc + (curr.company_week_off_days || 0), 0);
  const totalDeductionsSum = filteredSummary.reduce((acc, curr) => acc + curr.leave_deduction, 0);
  const totalNetPayableSum = filteredSummary.reduce((acc, curr) => acc + (curr.net_payable || 0), 0);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6 max-w-6xl mx-auto pb-10">
      <div className="flex flex-wrap min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (window.history.length > 1) {
                navigate(-1);
              } else {
                navigate('/dashboard');
              }
            }}
            className="text-gray-500 hover:text-gray-700 dark:text-neutral-400 dark:hover:text-white transition-colors p-1 -ml-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800"
            title={t('common.back', 'Back')}
            aria-label={t('common.back', 'Back')}
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h2 className="flex items-center gap-2.5 text-xl font-bold text-neutral-900 dark:text-white sm:text-2xl">
            <CalendarDays className="h-6 w-6 shrink-0" /> {canViewReports ? t('attendance.title', 'Attendance & Leave Management') : t('attendance.monthlyAttendance', 'Monthly Attendance')}
          </h2>
        </div>
      </div>

      {/* Admin Multi-Company Scope */}
      <AdminCompanySwitcher variant="banner" />

      <AnimatePresence mode="wait">
        {error && (
          <motion.div
            key="error-alert"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.2 }}
            className="flex items-center justify-between gap-3 bg-red-50 dark:bg-rose-950/40 border border-red-200 dark:border-rose-800 text-red-700 dark:text-rose-300 px-4 py-3 rounded-xl text-sm shadow-sm"
          >
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError('')}
              className="text-red-500 hover:text-red-700 dark:text-rose-400 dark:hover:text-rose-200 p-0.5 rounded-lg transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        )}
        {success && (
          <motion.div
            key="success-alert"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.25 }}
            className="flex items-center justify-between gap-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 px-4 py-3 rounded-xl text-sm shadow-sm"
          >
            <div className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{success}</span>
            </div>
            <button
              type="button"
              onClick={() => setSuccess('')}
              className="text-emerald-600 hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-200 p-0.5 rounded-lg transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        )}
        {quotaWarning && (
          <motion.div
            key="quota-warning-alert"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.2 }}
            className="flex items-center justify-between gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-xl text-sm shadow-sm"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{quotaWarning}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Filters Header */}
      <GlassCard className="dark:bg-neutral-900/90 dark:border-neutral-800">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1.5">
              {t('attendance.employee', 'Employee')}
            </label>
            {empLoading ? (
              <LoadingSpinner />
            ) : (
              <select
                value={selectedEmployee}
                onChange={(e) => handleEmployeeChange(Number(e.target.value))}
                className="w-full px-4 py-3 rounded-xl border-2 border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white outline-none focus:border-black dark:focus:border-white transition-colors text-sm font-medium"
              >
                <option value={0} className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                  {t('attendance.selectEmployee', 'Select Employee (Overview)')}
                </option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id} className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                    {emp.full_name} ({emp.employee_code}){!emp.is_active ? ' - Deactivated' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1.5">
              {t('attendance.month', 'Month')}
            </label>
            <select
              value={month}
              onChange={(e) => {
                setMonth(Number(e.target.value));
                setSuccess('');
                setError('');
              }}
              className="w-full px-4 py-3 rounded-xl border-2 border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white outline-none focus:border-black dark:focus:border-white transition-colors text-sm font-medium"
            >
              {monthNames.map((name, i) => (
                <option key={i} value={i + 1} className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1.5">
              {t('attendance.year', 'Year')}
            </label>
            <select
              value={year}
              onChange={(e) => {
                setYear(Number(e.target.value));
                setSuccess('');
                setError('');
              }}
              className="w-full px-4 py-3 rounded-xl border-2 border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white outline-none focus:border-black dark:focus:border-white transition-colors text-sm font-medium"
            >
              {[2024, 2025, 2026, 2027].map((y) => (
                <option key={y} value={y} className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>
      </GlassCard>

      {selectedEmp && beforeJoiningMonth && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <strong>Attendance unavailable for {getMonthName(month)} {year}.</strong>{' '}
          {selectedEmp.full_name} joined on {formatDisplayDate(joiningDate)}. Select the joining month or a later month to view and save attendance.
        </div>
      )}

      {/* Pending Leave / Permission Request Review Card */}
      {selectedEmployee > 0 && pendingRequestsForEmp.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-3"
        >
          {pendingRequestsForEmp.map((req) => (
            <div
              key={req.id}
              className="rounded-2xl border-2 border-amber-300 dark:border-amber-700/80 bg-amber-50/90 dark:bg-amber-950/40 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-amber-200/80 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-amber-200 dark:bg-amber-800 text-amber-900 dark:text-amber-100 uppercase tracking-wide">
                      Pending {req.request_type.replace('_', ' ')}
                    </span>
                    <span className="text-xs text-amber-900 dark:text-amber-200 font-semibold">
                      {req.start_date === req.end_date ? req.start_date : `${req.start_date} to ${req.end_date}`}
                    </span>
                    {req.from_time && req.to_time ? (
                      <span className="text-xs text-amber-800 dark:text-amber-300 font-semibold">
                        ⏱️ {req.from_time} – {req.to_time} ({req.duration_hours || 2} hrs)
                      </span>
                    ) : req.duration_hours ? (
                      <span className="text-xs text-amber-800 dark:text-amber-300 font-medium">
                        ({req.duration_hours} {req.duration_hours === 1 ? 'hour' : 'hours'})
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm font-medium text-amber-950 dark:text-amber-100 mt-1">
                    {req.reason}
                  </p>
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                    Requested by {req.employee_name} ({req.emp_id})
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                <button
                  type="button"
                  disabled={leaveActionBusy === req.id}
                  onClick={() => handlePageLeaveDecision(req.id, 'APPROVED')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 text-xs font-bold shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <CheckCircle className="h-3.5 w-3.5" /> Approve
                </button>
                <button
                  type="button"
                  disabled={leaveActionBusy === req.id}
                  onClick={() => handlePageLeaveDecision(req.id, 'REJECTED')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 dark:border-rose-700 bg-white dark:bg-neutral-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 px-3.5 py-2 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" /> Reject
                </button>
              </div>
            </div>
          ))}
        </motion.div>
      )}

      {/* Calendar Grid (Shown only from the employee's joining month) */}
      {selectedEmployee > 0 && !beforeJoiningMonth && (
        <GlassCard className="dark:bg-neutral-900/90 dark:border-neutral-800">
          <div className="flex flex-col gap-4 mb-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">
                {monthNames[month - 1]} {year} — {t('attendance.cycleHelp', 'Click to cycle: Present → Leave → Half Day → Permission')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                The monthly Weekoff is a shared pool worth {weekoffPoolUnits} half-day units ({weekoffAllowance} paid day{weekoffAllowance === 1 ? '' : 's'}/month): a Leave costs 2 units, a Half Day costs 1 unit. If 1 unit remains when a full Leave is marked, it offsets half of it and converts it to a Half Day (only 0.5 day deducted). Whichever is marked first draws from the pool first. Up to {permissionAllowance} permission{permissionAllowance === 1 ? '' : 's'}/month allowed with 0 deduction (excess permissions deduct 1 day each — configurable in Settings → Company). Days matching the company's configured Weekly Off (Settings → Company) are locked as "Company Off" — always paid, never deducted.
              </p>
              {firstActiveDay > 1 && <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">Joined on {joiningDate}. Days before joining are locked and excluded.</p>}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
              <button
                type="button"
                onClick={clearAll}
                className="flex min-h-10 items-center justify-center gap-1 rounded-xl border border-neutral-200 dark:border-neutral-700 px-3.5 py-1.5 text-xs font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" /> {t('attendance.clear', 'Clear')}
              </button>
              <GradientButton onClick={handleSave} isLoading={bulkMark.isPending}>
                <Save className="h-4 w-4 mr-1.5" /> {t('attendance.saveAttendance', 'Save Attendance')}
              </GradientButton>
            </div>
          </div>

          {attLoading ? (
            <LoadingSpinner />
          ) : (
            <>
              {/* Day headers */}
              <div className="grid grid-cols-7 gap-1 sm:gap-2.5 md:gap-3 mb-2">
                {[
                  t('attendance.sun', 'Sun'),
                  t('attendance.mon', 'Mon'),
                  t('attendance.tue', 'Tue'),
                  t('attendance.wed', 'Wed'),
                  t('attendance.thu', 'Thu'),
                  t('attendance.fri', 'Fri'),
                  t('attendance.sat', 'Sat'),
                ].map((d) => (
                  <div key={d} className="text-center text-xs font-semibold text-neutral-500 dark:text-neutral-400 py-1">
                    {d}
                  </div>
                ))}
              </div>

              {/* Calendar days */}
              <div className="grid grid-cols-7 gap-1 sm:gap-2.5 md:gap-3">
                {/* Empty cells for offset */}
                {Array.from({ length: new Date(year, month - 1, 1).getDay() }, (_, i) => (
                  <div key={`empty-${i}`} />
                ))}

                {Array.from({ length: totalDays }, (_, i) => {
                  const day = i + 1;
                  const dateStr = formatDate(year, month, day);
                  const beforeJoiningDay = Boolean(joiningDate && dateStr < joiningDate);
                  const isCompanyWeekOff = companyWeekOffDates.has(dateStr);
                  const status = displayStatuses.get(dateStr) || 'present';
                  const bio = biometricMap.get(dateStr);

                  let bgClass = 'bg-white dark:bg-[#18181b] text-neutral-900 dark:text-neutral-100 border border-neutral-200 dark:border-[#27272a] hover:border-neutral-400 dark:hover:border-neutral-600';
                  let label = 'PRESENT';
                  let shortLabel = 'PRES';
                  if (status === 'leave') {
                    const isMissed = missedPunchNotices.has(dateStr);
                    bgClass = 'bg-rose-600 text-white border-transparent shadow-sm';
                    label = isMissed ? 'ABSENT' : 'LEAVE';
                    shortLabel = isMissed ? 'ABSENT' : 'LEAVE';
                  } else if (status === 'half_day') {
                    bgClass = 'bg-amber-500 text-white border-transparent shadow-sm';
                    label = 'HALF DAY';
                    shortLabel = 'HALF';
                  } else if (status === 'permission') {
                    bgClass = 'bg-purple-600 text-white border-transparent shadow-sm';
                    label = 'PERMISSION';
                    shortLabel = 'PERM';
                  } else if (status === 'weekoff') {
                    bgClass = 'bg-blue-600 text-white border-transparent shadow-sm';
                    label = 'WEEKOFF';
                    shortLabel = 'WKOFF';
                  } else if (status === 'weekoff_halfday') {
                    bgClass = 'bg-teal-600 text-white border-transparent shadow-sm';
                    label = 'WKOFF HALF';
                    shortLabel = 'W-HALF';
                  } else if (status === 'company_week_off') {
                    bgClass = 'bg-slate-500 text-white border-transparent shadow-sm';
                    label = 'COMPANY OFF';
                    shortLabel = 'CO. OFF';
                  }

                  const locked = beforeJoiningDay || isCompanyWeekOff;

                  return (
                    <button
                      key={day}
                      type="button"
                      disabled={locked}
                      aria-label={beforeJoiningDay ? `${dateStr}: before joining date` : `${dateStr}: ${label}`}
                      onClick={() => {
                        if (isLongPressActiveRef.current) {
                          isLongPressActiveRef.current = false;
                          return;
                        }
                        cycleStatus(dateStr);
                      }}
                      onTouchStart={(e) => {
                        if (e.touches && e.touches[0]) {
                          touchStartPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                        }
                        handleTouchStart(dateStr);
                      }}
                      onTouchMove={handleTouchMove}
                      onTouchEnd={handleTouchEnd}
                      onTouchCancel={handleTouchEnd}
                      className={`min-w-0 rounded-xl sm:rounded-2xl px-0.5 py-1.5 sm:px-2 sm:py-3 text-center transition-all flex flex-col items-center justify-center min-h-[52px] sm:min-h-[76px] aspect-square sm:aspect-auto group relative select-none ${
                        beforeJoiningDay
                          ? 'cursor-not-allowed border-neutral-200 bg-neutral-100 text-neutral-400 dark:border-neutral-800 dark:bg-neutral-900/40 dark:text-neutral-600'
                          : isCompanyWeekOff
                          ? `cursor-not-allowed ${bgClass}`
                          : `cursor-pointer ${bgClass}`
                      }`}
                    >
                      <span className="block text-sm min-[380px]:text-base sm:text-lg font-black tracking-tight leading-none mb-0.5 sm:mb-1">
                        {day}
                      </span>

                      <span className="text-[7.5px] min-[360px]:text-[8px] sm:text-[10px] font-bold tracking-tight sm:tracking-wider uppercase leading-none opacity-90 max-w-full truncate px-0.5">
                        {beforeJoiningDay ? (
                          <>
                            <span className="sm:hidden">N/A</span>
                            <span className="hidden sm:inline">Not Joined</span>
                          </>
                        ) : (
                          <>
                            <span className="sm:hidden">{shortLabel}</span>
                            <span className="hidden sm:inline">{label}</span>
                          </>
                        )}
                      </span>

                      {/* Small late arrival indicator badge (top-right) */}
                      {bio?.is_late && !beforeJoiningDay && (
                        <span className="absolute top-1 sm:top-1.5 right-1 sm:right-1.5 w-1.5 sm:w-2 h-1.5 sm:h-2 rounded-full bg-amber-400 ring-1.5 sm:ring-2 ring-neutral-900" title="Late arrival punch" />
                      )}

                      {/* Converted full leave to half-day indicator dot (top-left) and hover/touch notice */}
                      {convertedDates.has(dateStr) && !beforeJoiningDay && (
                        <>
                          <span
                            className="absolute top-1 sm:top-1.5 left-1 sm:left-1.5 w-2 sm:w-2.5 h-2 sm:h-2.5 rounded-full bg-teal-300 dark:bg-teal-400 ring-1.5 sm:ring-2 ring-neutral-900/40 shadow-sm cursor-pointer z-10 animate-pulse"
                            title={convertedDates.get(dateStr)?.reason}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveMobileNotice(convertedDates.get(dateStr) || null);
                            }}
                            onTouchEnd={(e) => {
                              e.stopPropagation();
                              setActiveMobileNotice(convertedDates.get(dateStr) || null);
                            }}
                          />

                          {/* Desktop Hover Notice Tooltip */}
                          <div className="pointer-events-none absolute bottom-full mb-2 left-1/2 -translate-x-1/2 hidden sm:group-hover:flex flex-col items-center z-40 w-60 sm:w-64 p-2.5 rounded-xl bg-neutral-900/95 dark:bg-neutral-800/95 text-white text-[11px] leading-snug shadow-2xl border border-neutral-700/80 backdrop-blur-sm">
                            <div className="flex items-center gap-1.5 font-bold text-teal-300 text-xs mb-1 w-full text-left">
                              <span>🔄 Converted to Half Day</span>
                            </div>
                            <p className="text-neutral-200 text-left font-normal">
                              Full day leave converted to <strong>Half Day</strong> because 1 Weekoff unit was applied from {convertedDates.get(dateStr)?.offsetFrom}.
                            </p>
                            <div className="mt-1.5 pt-1.5 border-t border-neutral-700/60 w-full text-left text-[10px] text-amber-300 font-semibold flex items-center gap-1">
                              <span>⚡ Only 0.5 day salary will be deducted.</span>
                            </div>
                            {/* Down arrow pointer */}
                            <div className="w-2.5 h-2.5 bg-neutral-900/95 dark:bg-neutral-800/95 rotate-45 border-r border-b border-neutral-700/80 -mb-1 mt-[-5px]" />
                          </div>
                        </>
                      )}

                      {/* Missed punch indicator dot (top-left, sky blue) and hover/touch notice */}
                      {!convertedDates.has(dateStr) && missedPunchNotices.has(dateStr) && !beforeJoiningDay && (
                        <>
                          <span
                            className="absolute top-1 sm:top-1.5 left-1 sm:left-1.5 w-2 sm:w-2.5 h-2 sm:h-2.5 rounded-full bg-sky-300 dark:bg-sky-400 ring-1.5 sm:ring-2 ring-white/80 dark:ring-neutral-900/60 shadow-sm cursor-pointer z-10 animate-pulse"
                            title={missedPunchNotices.get(dateStr)?.reason}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveMobileNotice(missedPunchNotices.get(dateStr) || null);
                            }}
                            onTouchEnd={(e) => {
                              e.stopPropagation();
                              setActiveMobileNotice(missedPunchNotices.get(dateStr) || null);
                            }}
                          />

                          {/* Desktop Hover Notice Tooltip */}
                          <div className="pointer-events-none absolute bottom-full mb-2 left-1/2 -translate-x-1/2 hidden sm:group-hover:flex flex-col items-center z-40 w-60 sm:w-64 p-2.5 rounded-xl bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white text-[11px] leading-snug shadow-2xl border border-sky-300 dark:border-sky-700/80 backdrop-blur-sm">
                            <div className="flex items-center gap-1.5 font-bold text-sky-600 dark:text-sky-300 text-xs mb-1 w-full text-left">
                              <span>{missedPunchNotices.get(dateStr)?.title}</span>
                            </div>
                            <p className="text-neutral-600 dark:text-neutral-200 text-left font-normal">
                              {missedPunchNotices.get(dateStr)?.reason}
                            </p>
                            <div className="mt-1.5 pt-1.5 border-t border-neutral-200 dark:border-neutral-700/60 w-full text-left text-[10px] text-rose-600 dark:text-rose-300 font-semibold flex items-center gap-1">
                              <span>{missedPunchNotices.get(dateStr)?.footer}</span>
                            </div>
                            <div className="w-2.5 h-2.5 bg-white dark:bg-neutral-900 rotate-45 border-r border-b border-sky-300 dark:border-sky-700/80 -mb-1 mt-[-5px]" />
                          </div>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Summary Legend matching screenshot */}
              <div className="mt-6 pt-4 border-t border-neutral-100 dark:border-neutral-800 flex items-center gap-4 sm:gap-6 text-xs sm:text-sm flex-wrap">
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded border border-neutral-400 dark:border-neutral-600 bg-transparent" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Present ({presentCount})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full bg-rose-600" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Leave ({leaveCount})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full bg-amber-500" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Half Day ({halfDayCount})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full bg-purple-600" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Perm ({permissionCount})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-blue-600" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Weekoff ({weekoffCount}/{weekoffAllowance})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-teal-600" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Wkoff Half ({weekoffHalfdayCount}/{weekoffPoolUnits})</span>
                </div>
                {convertedDates.size > 0 && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800 font-bold text-xs" title="1 Weekoff half unit used to offset a full day leave into a Half Day">
                    <span className="w-2 h-2 rounded-full bg-teal-400 ring-2 ring-neutral-900/40" />
                    <span>Converted: {convertedDates.size}</span>
                  </div>
                )}
                {missedPunchNotices.size > 0 && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 font-bold text-xs" title="Employee missed punch-in or punch-out, marked as Absent (salary deducted)">
                    <span className="w-2 h-2 rounded-full bg-sky-400 ring-2 ring-sky-500/30" />
                    <span>Missed Punch (Absent): {missedPunchNotices.size}</span>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-slate-500" />
                  <span className="text-neutral-600 dark:text-neutral-300 font-medium">Company Off ({companyWeekOffCount})</span>
                </div>

                {/* Biometric summary stats */}
                {totalDurationHours > 0 && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 border border-neutral-200 dark:border-neutral-700 font-bold text-xs">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Total Worked: {totalDurationHours.toFixed(1)} hrs</span>
                  </div>
                )}

                {lateArrivalsCount > 0 && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-bold text-xs">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Late Punches: {lateArrivalsCount}</span>
                  </div>
                )}

                <div className="w-full flex items-center justify-between sm:justify-end gap-2.5 font-bold text-neutral-900 dark:text-white sm:ml-auto sm:w-auto text-xs sm:text-sm flex-wrap">
                  <span>Working: {presentCount + weekoffCount + weekoffHalfdayCount + companyWeekOffCount}</span>
                  <span className="text-neutral-300 dark:text-neutral-700">|</span>
                  <span>Leaves: {leaveCount + (halfDayCount * 0.5) + (Math.max(0, permissionCount - permissionAllowance) * 1.0)}d</span>
                  <span className="text-neutral-300 dark:text-neutral-700">|</span>
                  <span>Eligible: {activeDays}d{isSelectedEmpJoiningMonth ? ` (from ${formatDisplayDate(joiningDate)})` : ''}</span>
                  {selectedEmp && (
                    <>
                      <span className="text-neutral-300 dark:text-neutral-700">|</span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        Est. Net Pay: ₹{estimatedSalary.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        {isSelectedEmpJoiningMonth && <span className="ml-1 text-[11px] font-normal text-amber-600 dark:text-amber-400">(joining prorated)</span>}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </GlassCard>
      )}

      {/* Biometric Daily Punch Audit & Working Hours Breakdown */}
      {selectedEmployee > 0 && !beforeJoiningMonth && (
        <GlassCard className="dark:bg-neutral-900/90 dark:border-neutral-800">
          <div 
            onClick={() => setShowBiometricTimesheet(!showBiometricTimesheet)}
            className={`flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between cursor-pointer select-none transition-colors ${showBiometricTimesheet ? 'pb-3 border-b border-neutral-100 dark:border-neutral-800' : ''}`}
          >
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5 text-neutral-600 dark:text-neutral-400" />
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">
                Biometric Punch Timesheet & Daily Hours ({selectedEmp?.full_name})
              </h3>
              <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-neutral-100 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 border border-neutral-200 dark:border-neutral-700">
                {bioPunchDaysCount} Punches Recorded
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowBiometricTimesheet(!showBiometricTimesheet);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors shadow-sm cursor-pointer"
            >
              <span>{showBiometricTimesheet ? 'Hide Daily Logs' : 'Show Daily Logs'}</span>
              {showBiometricTimesheet ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>

          {/* Collapsible Content with smooth expand & collapse animation */}
          <AnimatePresence initial={false}>
            {showBiometricTimesheet && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden pt-4"
              >
                <div className="overflow-x-auto max-h-[430px] overflow-y-auto rounded-xl border border-neutral-200/60 dark:border-neutral-800/80 shadow-inner">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-white dark:bg-neutral-900 z-10 shadow-sm">
                      <tr className="border-b border-neutral-200 dark:border-neutral-800 text-neutral-500 dark:text-neutral-400 font-bold uppercase tracking-wider">
                        <th className="py-2.5 px-3">{t('attendance.date', 'Date')}</th>
                        <th className="py-2.5 px-3">{t('attendance.day', 'Day')}</th>
                        <th className="py-2.5 px-3">{t('attendance.checkIn', 'Check-In')}</th>
                        <th className="py-2.5 px-3">{t('attendance.checkOut', 'Check-Out')}</th>
                        <th className="py-2.5 px-3">{t('attendance.workingHours', 'Working Hours')}</th>
                        <th className="py-2.5 px-3">{t('attendance.biometricVerification', 'Biometric Verification')}</th>
                        <th className="py-2.5 px-3">{t('attendance.payslipStatus', 'Payslip Status')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {Array.from({ length: totalDays }, (_, i) => {
                        const day = i + 1;
                        const dateStr = formatDate(year, month, day);
                        const displayDate = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
                        const beforeJoiningDay = Boolean(joiningDate && dateStr < joiningDate);
                        const status = displayStatuses.get(dateStr) || 'present';
                        const bio = biometricMap.get(dateStr);
                        const dObj = new Date(year, month - 1, day);
                        const dayName = dObj.toLocaleDateString('en-US', { weekday: 'short' });

                        if (beforeJoiningDay) return null;

                        return (
                          <tr key={dateStr} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/40 transition-colors">
                            <td className="py-2.5 px-3 font-semibold text-neutral-900 dark:text-white">{displayDate}</td>
                            <td className="py-2.5 px-3 text-neutral-500 dark:text-neutral-400 font-medium">{dayName}</td>
                            <td className="py-2.5 px-3 font-mono font-medium text-emerald-600 dark:text-emerald-400">
                              {editingCheckinDate === dateStr ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="time"
                                    value={checkinTimeInput}
                                    onChange={(e) => setCheckinTimeInput(e.target.value)}
                                    className="w-[88px] rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-1.5 py-0.5 text-[11px] text-neutral-900 dark:text-white outline-none focus:border-black dark:focus:border-white"
                                  />
                                  <button
                                    type="button"
                                    disabled={checkinActionBusy}
                                    onClick={() => handleSaveCheckinTime(dateStr, bio?.bio_record_id || null)}
                                    className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingCheckinDate(null)}
                                    className="px-2 py-0.5 rounded border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : bio?.check_in ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <span>🟢 {bio.check_in}</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingCheckinDate(dateStr);
                                      setCheckinTimeInput(to24HourInput(bio.check_in, '09:30'));
                                      setError('');
                                    }}
                                    className="text-[10px] text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 underline cursor-pointer"
                                    title="Edit punch-in time"
                                  >
                                    Edit
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingCheckinDate(dateStr);
                                    setCheckinTimeInput('09:30');
                                    setError('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold cursor-pointer hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                                >
                                  + Set In Time
                                </button>
                              )}
                              {bio?.permission_out && (
                                <div className="mt-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                                  ⏱️ Permission: {bio.permission_out} {bio.permission_in ? `– ${bio.permission_in}` : '(not back yet)'}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono font-medium text-rose-600 dark:text-rose-400">
                              {editingCheckoutDate === dateStr ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="time"
                                    value={checkoutTimeInput}
                                    onChange={(e) => setCheckoutTimeInput(e.target.value)}
                                    className="w-[88px] rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-1.5 py-0.5 text-[11px] text-neutral-900 dark:text-white outline-none focus:border-black dark:focus:border-white"
                                  />
                                  <button
                                    type="button"
                                    disabled={checkoutActionBusy}
                                    onClick={() => handleSaveCheckoutTime(dateStr, bio?.bio_record_id || null)}
                                    className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingCheckoutDate(null)}
                                    className="px-2 py-0.5 rounded border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : bio?.check_out ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <span>🔴 {bio.check_out}</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingCheckoutDate(dateStr);
                                      setCheckoutTimeInput(to24HourInput(bio.check_out, '18:30'));
                                      setError('');
                                    }}
                                    className="text-[10px] text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 underline cursor-pointer"
                                    title="Edit punch-out time"
                                  >
                                    Edit
                                  </button>
                                </div>
                              ) : bio?.check_in ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingCheckoutDate(dateStr);
                                    setCheckoutTimeInput('18:30');
                                    setError('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[11px] font-semibold cursor-pointer hover:bg-amber-100 dark:hover:bg-amber-900/60"
                                >
                                  ⚠️ Set Out Time
                                </button>
                              ) : (
                                <span className="text-neutral-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-bold text-neutral-800 dark:text-neutral-200">
                              {bio?.duration_hours !== null && bio?.duration_hours !== undefined ? (
                                `⏱️ ${bio.duration_hours} hrs`
                              ) : (
                                <span className="text-neutral-400 font-normal">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              {bio?.missed_punch_type === 'missed_checkout' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                                  ⚠️ Missed Out
                                </span>
                              ) : bio?.missed_punch_type === 'missed_checkin' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                                  ⚠️ Missed In
                                </span>
                              ) : bio?.is_late ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                  ⚡ Late Punch
                                </span>
                              ) : bio?.check_in ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  ✓ On-Time ({bio.distance_meters ? `${bio.distance_meters}m` : 'Office'})
                                </span>
                              ) : (
                                <span className="text-neutral-400 font-normal">No Punch</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="inline-flex items-center gap-1.5">
                                <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                                  status === 'leave' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300' :
                                  status === 'half_day' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' :
                                  status === 'permission' ? 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300' :
                                  status === 'weekoff' ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300' :
                                  status === 'weekoff_halfday' ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300' :
                                  status === 'company_week_off' ? 'bg-slate-200 text-slate-800 dark:bg-slate-800/60 dark:text-slate-300' :
                                  'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                }`}>
                                  {missedPunchNotices.has(dateStr) ? 'ABSENT' : status.replace(/_/g, ' ')}
                                </span>
                                {missedPunchNotices.has(dateStr) && (
                                  <button
                                    type="button"
                                    onClick={() => setActiveMobileNotice(missedPunchNotices.get(dateStr) || null)}
                                    title={missedPunchNotices.get(dateStr)?.reason}
                                    className="w-2.5 h-2.5 rounded-full bg-sky-400 ring-2 ring-sky-400/30 cursor-pointer animate-pulse shrink-0"
                                    aria-label="Missed punch leave info"
                                  />
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </GlassCard>
      )}

      {/* Month-wise Leave & Salary Summary Report */}
      {canViewReports && <GlassCard className="dark:bg-neutral-900/90 dark:border-neutral-800">
        {notJoinedCount > 0 && (
          <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            {notJoinedCount} employee(s) joined after {getMonthName(month)} {year} and are excluded from this month's attendance and salary summary.
          </div>
        )}
        <div className={`flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between transition-colors ${isReportOpen ? 'pb-3 border-b border-neutral-100 dark:border-neutral-800' : ''}`}>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base sm:text-lg font-bold text-neutral-900 dark:text-white">
                {t('attendance.leaveSummary', 'Leave Summary')} — {monthNames[month - 1]} {year}
              </h3>
              <span className="text-xs px-2.5 py-0.5 rounded-full font-semibold bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300">
                {totalEmployeesCount} {t('attendance.totalEmployees', 'Employees')}
              </span>
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              Overall monthly attendance, deductions & net payable calculation
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Filter Dropdown */}
            <div className="relative inline-flex items-center">
              <Filter className="absolute left-3 h-3.5 w-3.5 text-neutral-400 pointer-events-none" />
              <select
                value={reportFilter}
                onChange={(e) => setReportFilter(e.target.value as any)}
                className="pl-8 pr-7 py-2 rounded-xl text-xs font-semibold border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-200 outline-none hover:border-neutral-400 dark:hover:border-neutral-500 transition-colors cursor-pointer appearance-none"
              >
                <option value="all" className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">All Employees</option>
                <option value="leaves" className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">With Leaves Only</option>
                <option value="deductions" className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">With Deductions Only</option>
              </select>
              <ChevronDown className="absolute right-2.5 h-3.5 w-3.5 text-neutral-400 pointer-events-none" />
            </div>

            {/* Expand / Collapse Dropdown Button */}
            <button
              type="button"
              onClick={() => setIsReportOpen(!isReportOpen)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors shadow-sm"
              title={isReportOpen ? 'Hide overall report' : 'Show overall report'}
            >
              <span>{isReportOpen ? 'Collapse' : 'Expand Report'}</span>
              {isReportOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Collapsible Content */}
        <AnimatePresence initial={false}>
          {isReportOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden pt-4"
            >
              {summaryLoading ? (
                <div className="py-8 flex justify-center">
                  <LoadingSpinner />
                </div>
              ) : filteredSummary && filteredSummary.length > 0 ? (
                <>
                  {/* Mobile Card View (md:hidden) */}
                  <div className="space-y-3 md:hidden">
                    {filteredSummary.map((s) => (
                      <div key={s.employee_id} className="rounded-xl border border-neutral-200 dark:border-neutral-800 p-4 bg-neutral-50 dark:bg-neutral-900/60">
                        <div className="mb-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="break-words font-bold text-neutral-900 dark:text-white text-sm">{s.employee_name}</p>
                              {s.is_joining_month && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                                  Joined {s.date_of_joining}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">{s.employee_code}</p>
                          </div>
                          <div className="text-right">
                            <span className="block text-[10px] uppercase font-bold tracking-wider text-neutral-400">Net Payable</span>
                            <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                              ₹{s.net_payable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </span>
                            {s.is_joining_month && (
                              <span className="block text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                Prorated ({s.total_days}/{totalDays}d)
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                          <div className="rounded-lg bg-white dark:bg-neutral-800 p-2 border border-neutral-100 dark:border-neutral-700/60">
                            <span className="block text-[10px] text-neutral-500 dark:text-neutral-400 uppercase font-semibold">Eligible Days</span>
                            <span className="font-bold text-neutral-800 dark:text-neutral-200">
                              {s.total_days} {s.is_joining_month ? `/${totalDays}d` : ''}
                            </span>
                          </div>
                          <div className="rounded-lg bg-white dark:bg-neutral-800 p-2 border border-neutral-100 dark:border-neutral-700/60">
                            <span className="block text-[10px] text-neutral-500 dark:text-neutral-400 uppercase font-semibold">Present</span>
                            <span className="font-bold text-neutral-800 dark:text-neutral-200">{s.present_days}</span>
                          </div>
                          <div className="rounded-lg bg-blue-50 dark:bg-blue-950/40 p-2 border border-blue-100 dark:border-blue-900/60">
                            <span className="block text-[10px] text-blue-600 dark:text-blue-400 uppercase font-semibold">Weekoff</span>
                            <span className="font-bold text-blue-800 dark:text-blue-300">{s.weekoff_days}/{weekoffAllowance}</span>
                          </div>
                          <div className="rounded-lg bg-teal-50 dark:bg-teal-950/40 p-2 border border-teal-100 dark:border-teal-900/60">
                            <span className="block text-[10px] text-teal-600 dark:text-teal-400 uppercase font-semibold">Weekoff Half</span>
                            <span className="font-bold text-teal-800 dark:text-teal-300">{s.weekoff_halfday_days || 0}/{weekoffPoolUnits}</span>
                          </div>
                          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/40 p-2 border border-slate-100 dark:border-slate-700/60">
                            <span className="block text-[10px] text-slate-600 dark:text-slate-400 uppercase font-semibold">Company Off</span>
                            <span className="font-bold text-slate-800 dark:text-slate-300">{s.company_week_off_days || 0}</span>
                          </div>
                          <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 p-2 border border-rose-100 dark:border-rose-900/60">
                            <span className="block text-[10px] text-rose-600 dark:text-rose-400 uppercase font-semibold">Full Leave (1.0)</span>
                            <span className="font-bold text-rose-800 dark:text-rose-300">{s.leave_days}</span>
                          </div>
                          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 p-2 border border-amber-100 dark:border-amber-900/60">
                            <span className="block text-[10px] text-amber-600 dark:text-amber-400 uppercase font-semibold">Half Day (0.5)</span>
                            <span className="font-bold text-amber-800 dark:text-amber-300">{s.half_day_days || 0}</span>
                          </div>
                          <div className="rounded-lg bg-purple-50 dark:bg-purple-950/40 p-2 border border-purple-100 dark:border-purple-900/60">
                            <span className="block text-[10px] text-purple-600 dark:text-purple-400 uppercase font-semibold">Permission (Max {permissionAllowance} Free)</span>
                            <span className="font-bold text-purple-800 dark:text-purple-300">{s.permission_days || 0}</span>
                          </div>
                        </div>

                        <div className="mt-2.5 pt-2 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between text-xs font-semibold">
                          <span className="text-neutral-500 dark:text-neutral-400">Leave Deduction:</span>
                          <span className={s.leave_deduction > 0 ? 'text-rose-600 dark:text-rose-400 font-bold' : 'text-neutral-400'}>
                            {s.leave_deduction > 0 ? `₹${s.leave_deduction.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Desktop Table View (md:block) with 100% Guaranteed Alignment */}
                  <div className="hidden md:block overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-700/80 shadow-sm">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-neutral-100/90 dark:bg-neutral-800/90">
                        <tr className="text-xs font-bold uppercase tracking-wider border-b border-neutral-200 dark:border-neutral-700">
                          <th className="py-3.5 px-4 text-left text-neutral-700 dark:text-neutral-200">{t('attendance.employee', 'Employee')}</th>
                          <th className="py-3.5 px-4 text-left text-neutral-700 dark:text-neutral-200">{t('employees.employeeCode', 'Code')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">Eligible Days</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.present', 'Present')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.weekoff', 'Weekoff')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">Wkoff Half</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.companyOff', 'Company Off')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.leave', 'Leave')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.halfDay', 'Half Day')}</th>
                          <th className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200">{t('attendance.permission', 'Permission')}</th>
                          <th className="py-3.5 px-4 text-right text-neutral-700 dark:text-neutral-200">{t('attendance.totalDeductions', 'Deduction')}</th>
                          <th className="py-3.5 px-4 text-right text-neutral-700 dark:text-neutral-200">{t('attendance.netPayable', 'Net Payable')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800 bg-white/40 dark:bg-neutral-900/40 text-sm">
                        {filteredSummary.map((s) => (
                          <tr
                            key={s.employee_id}
                            className={`transition-colors hover:bg-neutral-100/60 dark:hover:bg-neutral-800/50 ${selectedEmployee === s.employee_id ? 'bg-neutral-100/80 dark:bg-neutral-800/70 font-medium' : ''}`}
                          >
                            <td className="py-3.5 px-4 font-semibold text-neutral-900 dark:text-white">
                              <div className="flex items-center gap-2">
                                <span>{s.employee_name}</span>
                                {s.is_joining_month && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title={`Joined on ${s.date_of_joining}`}>
                                    Joined {s.date_of_joining}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 px-4 text-neutral-500 dark:text-neutral-300 font-mono text-xs">
                              {s.employee_code}
                            </td>
                            <td className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200 font-medium">
                              <div>{s.total_days}</div>
                              {s.is_joining_month && (
                                <span className="block text-[10px] text-neutral-500 dark:text-neutral-400">of {totalDays}d</span>
                              )}
                            </td>
                            <td className="py-3.5 px-3 text-center text-neutral-700 dark:text-neutral-200 font-medium">
                              {s.present_days}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${s.weekoff_days > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.weekoff_days}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${(s.weekoff_halfday_days || 0) > 0 ? 'text-teal-600 dark:text-teal-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.weekoff_halfday_days || 0}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${(s.company_week_off_days || 0) > 0 ? 'text-slate-600 dark:text-slate-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.company_week_off_days || 0}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${s.leave_days > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.leave_days}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${(s.half_day_days || 0) > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.half_day_days || 0}
                            </td>
                            <td className={`py-3.5 px-3 text-center font-bold ${(s.permission_days || 0) > 0 ? 'text-purple-600 dark:text-purple-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.permission_days || 0}
                            </td>
                            <td className={`py-3.5 px-4 text-right font-bold ${s.leave_deduction > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-neutral-400 dark:text-neutral-500'}`}>
                              {s.leave_deduction > 0 ? `₹${s.leave_deduction.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                            </td>
                            <td className="py-3.5 px-4 text-right font-bold text-emerald-600 dark:text-emerald-400">
                              <div>
                                ₹{s.net_payable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </div>
                              {s.is_joining_month && (
                                <span className="block text-[10px] font-normal text-amber-600 dark:text-amber-400">
                                  Prorated ({s.total_days}/{totalDays}d)
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      {/* Summary Table Footer */}
                      <tfoot>
                        <tr className="bg-neutral-100/90 dark:bg-neutral-800/80 border-t-2 border-neutral-300 dark:border-neutral-700 text-xs font-bold text-neutral-900 dark:text-white">
                          <td className="py-3.5 px-4" colSpan={2}>
                            Total ({totalEmployeesCount} Employees)
                          </td>
                          <td className="py-3.5 px-3 text-center text-neutral-400 dark:text-neutral-500">—</td>
                          <td className="py-3.5 px-3 text-center text-neutral-400 dark:text-neutral-500">—</td>
                          <td className="py-3.5 px-3 text-center text-neutral-400 dark:text-neutral-500">—</td>
                          <td className="py-3.5 px-3 text-center text-sm font-extrabold text-teal-600 dark:text-teal-400">
                            {totalWeekoffHalfSum}
                          </td>
                          <td className="py-3.5 px-3 text-center text-sm font-extrabold text-slate-600 dark:text-slate-400">
                            {totalCompanyWeekOffSum}
                          </td>
                          <td className="py-3.5 px-3 text-center text-sm font-extrabold text-rose-600 dark:text-rose-400">
                            {totalLeavesSum}
                          </td>
                          <td className="py-3.5 px-3 text-center text-sm font-extrabold text-amber-600 dark:text-amber-400">
                            {totalHalfDaysSum}
                          </td>
                          <td className="py-3.5 px-3 text-center text-sm font-extrabold text-purple-600 dark:text-purple-400">
                            {totalPermissionsSum}
                          </td>
                          <td className="py-3.5 px-4 text-right text-sm font-extrabold text-rose-600 dark:text-rose-400">
                            {totalDeductionsSum > 0 ? `₹${totalDeductionsSum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '₹0.00'}
                          </td>
                          <td className="py-3.5 px-4 text-right text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
                            ₹{totalNetPayableSum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </>
              ) : (
                <p className="text-xs text-neutral-500 dark:text-neutral-400 py-4 text-center">
                  No attendance records found for {getMonthName(month)} {year}.
                </p>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>}

      {/* Mobile Long-Press / Tap Dialog for Converted Leave Notice */}
      <AnimatePresence>
        {activeMobileNotice && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
            onClick={() => setActiveMobileNotice(null)}
          >
            <motion.div
              initial={{ opacity: 0, y: 30, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 30, scale: 0.95 }}
              transition={{ duration: 0.2 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl p-5 bg-neutral-900 text-white shadow-2xl border border-neutral-700/80"
            >
              <div className="flex items-center justify-between gap-3 mb-2.5">
                <div className="flex items-center gap-2">
                  <span className={`w-3 h-3 rounded-full ring-2 animate-pulse ${
                    activeMobileNotice.kind === 'missed_punch'
                      ? 'bg-sky-400 ring-sky-500/40'
                      : 'bg-teal-400 ring-teal-500/40'
                  }`} />
                  <h4 className={`font-extrabold text-sm sm:text-base flex items-center gap-1.5 ${
                    activeMobileNotice.kind === 'missed_punch' ? 'text-sky-300' : 'text-teal-300'
                  }`}>
                    <span>{activeMobileNotice.title || '🔄 Converted to Half Day'}</span>
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveMobileNotice(null)}
                  className="p-1.5 rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {activeMobileNotice.kind === 'missed_punch' ? (
                <p className="text-xs sm:text-sm text-neutral-200 leading-relaxed font-normal">
                  {activeMobileNotice.reason} <span className="text-sky-300 font-semibold">({activeMobileNotice.offsetFrom})</span>
                </p>
              ) : (
                <p className="text-xs sm:text-sm text-neutral-200 leading-relaxed font-normal">
                  Full day leave converted to <strong className="text-white">Half Day</strong> because 1 Weekoff unit was applied from <span className="text-teal-300 font-semibold">{activeMobileNotice.offsetFrom}</span>.
                </p>
              )}

              <div className="mt-3.5 pt-3 border-t border-neutral-800 flex items-center justify-between gap-2 text-xs">
                <div className={`font-bold flex items-center gap-1.5 ${
                  activeMobileNotice.kind === 'missed_punch' ? 'text-rose-300' : 'text-amber-300'
                }`}>
                  <span>{activeMobileNotice.footer || '⚡ Only 0.5 day salary will be deducted.'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveMobileNotice(null)}
                  className={`px-3 py-1.5 rounded-xl text-neutral-950 font-bold text-xs transition-colors cursor-pointer ${
                    activeMobileNotice.kind === 'missed_punch'
                      ? 'bg-sky-400 hover:bg-sky-300'
                      : 'bg-teal-500 hover:bg-teal-400'
                  }`}
                >
                  Got it
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
