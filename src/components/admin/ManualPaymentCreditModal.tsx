'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  X,
  CreditCard,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Landmark,
  Smartphone,
  Banknote,
  MoreHorizontal,
} from 'lucide-react';

export interface CourseOption {
  id: string;
  name: string;
  type: string;
  isEnrolled?: boolean;
}

interface ManualPaymentCreditModalProps {
  isOpen: boolean;
  onClose: () => void;
  learnerId: string;
  learnerName: string;
  courses: CourseOption[];
  defaultCourseId?: string;
}

type PaymentMethod = 'upi' | 'bank_transfer' | 'cash' | 'other';
type Currency = 'INR' | 'USD';

const PAYMENT_METHODS: Array<{
  value: PaymentMethod;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'upi', label: 'UPI', icon: Smartphone },
  { value: 'bank_transfer', label: 'Bank Transfer', icon: Landmark },
  { value: 'cash', label: 'Cash', icon: Banknote },
  { value: 'other', label: 'Other', icon: MoreHorizontal },
];

export function ManualPaymentCreditModal({
  isOpen,
  onClose,
  learnerId,
  learnerName,
  courses,
  defaultCourseId,
}: ManualPaymentCreditModalProps) {
  const router = useRouter();

  const initialCourse =
    defaultCourseId ||
    courses.find((c) => c.isEnrolled)?.id ||
    courses[0]?.id ||
    '';

  const [courseId, setCourseId] = useState<string>(initialCourse);
  const [amount, setAmount] = useState<string>('');
  const [currency, setCurrency] = useState<Currency>('INR');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('upi');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [credits, setCredits] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [enrollIfNeeded, setEnrollIfNeeded] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setCourseId(
        defaultCourseId ||
          courses.find((c) => c.isEnrolled)?.id ||
          courses[0]?.id ||
          ''
      );
      setAmount('');
      setCurrency('INR');
      setPaymentMethod('upi');
      setReferenceNumber('');
      setCredits('');
      setNote('');
      setEnrollIfNeeded(true);
      setError(null);
      setSuccess(false);
    }
  }, [isOpen, defaultCourseId, courses]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsedAmount = parseFloat(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Please enter a valid positive payment amount.');
      return;
    }

    const parsedCredits = credits.trim() === '' ? 0 : parseFloat(credits);
    if (!Number.isFinite(parsedCredits) || parsedCredits < 0) {
      setError('Credits must be 0 or a positive number.');
      return;
    }

    if (parsedCredits > 0 && !courseId) {
      setError('Please select a course when allocating credits.');
      return;
    }

    try {
      setSubmitting(true);

      const payload: Record<string, unknown> = {
        learnerId,
        amount: parsedAmount,
        currency,
        paymentMethod,
        enrollIfNeeded,
      };

      if (courseId) payload.courseId = courseId;
      if (referenceNumber.trim()) payload.referenceNumber = referenceNumber.trim();
      if (credits.trim() !== '') payload.credits = parsedCredits;
      if (note.trim()) payload.note = note.trim();

      const res = await fetch('/api/v1/payments/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || json?.message || 'Failed to record manual payment');
      }

      setSuccess(true);
      router.refresh();
      setTimeout(() => {
        onClose();
      }, 650);
    } catch (err: any) {
      setError(err?.message || 'Failed to record manual payment');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#161B26] border border-gray-200 dark:border-gray-800 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-gray-50/70 dark:bg-gray-900/40">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-gray-900 dark:text-gray-100">
                Record Manual Payment & Credits
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Learner: <span className="font-semibold text-gray-700 dark:text-gray-200">{learnerName}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="flex items-center gap-2.5 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Payment recorded and credits updated successfully!</span>
            </div>
          )}

          {/* Course Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
              Course {parseFloat(credits || '0') > 0 ? <span className="text-rose-500">*</span> : '(Optional)'}
            </label>
            <select
              value={courseId}
              onChange={(e) => setCourseId(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">-- No specific course --</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.type.replace(/_/g, ' ')}){c.isEnrolled ? ' · Enrolled' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Amount + Currency */}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 space-y-1.5">
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
                Amount <span className="text-rose-500">*</span>
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="e.g. 12000"
                className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as Currency)}
                className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
              </select>
            </div>
          </div>

          {/* Payment Method */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
              Payment Method <span className="text-rose-500">*</span>
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PAYMENT_METHODS.map((pm) => {
                const Icon = pm.icon;
                const active = paymentMethod === pm.value;
                return (
                  <button
                    key={pm.value}
                    type="button"
                    onClick={() => setPaymentMethod(pm.value)}
                    className={`flex flex-col items-center justify-center gap-1 py-2.5 px-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-500 text-blue-700 dark:text-blue-300 shadow-2xs'
                        : 'bg-white dark:bg-gray-800/40 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{pm.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Reference Number + Credits */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
                Reference / UTR No.
              </label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="e.g. UTR123456789"
                className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
                Credits to Add
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={credits}
                onChange={(e) => setCredits(e.target.value)}
                placeholder="e.g. 12"
                className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* Enroll if needed */}
          {courseId && (
            <label className="flex items-center gap-2.5 text-xs font-medium text-gray-700 dark:text-gray-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={enrollIfNeeded}
                onChange={(e) => setEnrollIfNeeded(e.target.checked)}
                className="w-4 h-4 rounded border-gray-300 dark:border-gray-700 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span>Enroll learner in selected course if not already enrolled</span>
            </label>
          )}

          {/* Note */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-gray-700 dark:text-gray-200">
              Payment Note
            </label>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional receipt details, bank name, or remarks..."
              className="w-full px-3.5 py-2 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100 dark:border-gray-800">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl border border-gray-200 dark:border-gray-700 text-xs font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || success}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Recording...
                </>
              ) : (
                <>
                  <CreditCard className="w-3.5 h-3.5" />
                  Record Payment & Top-up
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ManualPaymentCreditButtonProps {
  learnerId: string;
  learnerName: string;
  courses: CourseOption[];
  defaultCourseId?: string;
}

export function ManualPaymentCreditButton({
  learnerId,
  learnerName,
  courses,
  defaultCourseId,
}: ManualPaymentCreditButtonProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
      >
        <CreditCard className="w-3.5 h-3.5" />
        Record Payment / Top-up Credits
      </button>

      <ManualPaymentCreditModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        learnerId={learnerId}
        learnerName={learnerName}
        courses={courses}
        defaultCourseId={defaultCourseId}
      />
    </>
  );
}
