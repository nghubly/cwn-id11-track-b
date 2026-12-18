'use client';

/** report-date · changing the date reloads the report for that day (Asia/Bangkok). */
export default function ReportDate({ value }: { value: string }) {
  return (
    <input
      type="date"
      name="date"
      defaultValue={value}
      data-testid="report-date"
      onChange={(e) => { if (e.currentTarget.value) e.currentTarget.form?.requestSubmit(); }}
    />
  );
}
