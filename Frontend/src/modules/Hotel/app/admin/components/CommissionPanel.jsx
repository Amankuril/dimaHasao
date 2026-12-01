import React, { useEffect, useMemo, useState } from 'react';
import { Percent, Search, Loader2, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import adminService from '../../../services/adminService';

/*
 * Hotel commission, run like food's restaurant commissions: one platform
 * default (also on the Settings page) and an optional rate per property,
 * either a percentage of the stay or a fixed amount per booking. A change
 * applies to bookings made after it; past bookings keep what they stored.
 * The page used to say "20%" whatever the setting was.
 */

const currency = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

const describe = (commission, fallback) =>
    commission
        ? commission.type === 'amount'
            ? `₹${commission.value} per booking`
            : `${commission.value}% of stay`
        : `Default (${fallback}%)`;

function PropertyRow({ property, defaultRate, onSaved }) {
    const [type, setType] = useState(property.commission?.type || 'percentage');
    const [value, setValue] = useState(property.commission ? String(property.commission.value) : '');
    const [saving, setSaving] = useState(false);

    const save = async (reset = false) => {
        if (!reset) {
            const num = Number(value);
            if (value === '' || !Number.isFinite(num) || num < 0 || (type === 'percentage' && num > 100)) {
                toast.error(type === 'percentage' ? 'Enter a percentage between 0 and 100' : 'Enter an amount of 0 or more');
                return;
            }
        }
        setSaving(true);
        try {
            const res = await adminService.updatePropertyCommission(property._id, reset ? { reset: true } : { type, value: Number(value) });
            if (res?.success) {
                toast.success(reset ? 'Back to the default rate' : 'Commission saved');
                if (reset) setValue('');
                onSaved(property._id, reset ? null : { type, value: Number(value) });
            }
        } catch (err) {
            toast.error(err?.response?.data?.message || 'Could not save commission');
        } finally {
            setSaving(false);
        }
    };

    return (
        <tr className="hover:bg-neutral-50/60">
            <td className="px-4 py-3">
                <p className="text-sm font-medium text-neutral-900">{property.propertyName || 'Untitled'}</p>
                <p className="text-xs text-neutral-500">{[property.partnerName, property.city].filter(Boolean).join(' · ') || '—'}</p>
            </td>
            <td className="px-4 py-3 text-xs text-neutral-600">{describe(property.commission, defaultRate)}</td>
            <td className="px-4 py-3">
                <div className="flex items-center gap-2">
                    <select
                        value={type}
                        onChange={(e) => setType(e.target.value)}
                        className="rounded-md border border-neutral-200 px-2 py-1.5 text-xs outline-none focus:border-neutral-400"
                    >
                        <option value="percentage">% of stay</option>
                        <option value="amount">₹ per booking</option>
                    </select>
                    <input
                        type="number"
                        min="0"
                        max={type === 'percentage' ? 100 : undefined}
                        value={value}
                        placeholder={type === 'percentage' ? String(defaultRate) : '0'}
                        onChange={(e) => setValue(e.target.value)}
                        className="w-24 rounded-md border border-neutral-200 px-2 py-1.5 text-xs tabular-nums outline-none focus:border-neutral-400"
                    />
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => save(false)}
                        className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                        {saving ? <Loader2 size={12} className="animate-spin" /> : 'Save'}
                    </button>
                    {property.commission ? (
                        <button
                            type="button"
                            disabled={saving}
                            onClick={() => save(true)}
                            title="Use the default rate"
                            className="rounded-md border border-neutral-200 p-1.5 text-neutral-500 hover:bg-neutral-50 disabled:opacity-50"
                        >
                            <RotateCcw size={12} />
                        </button>
                    ) : null}
                </div>
            </td>
        </tr>
    );
}

export default function CommissionPanel({ onOverview }) {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [defaultInput, setDefaultInput] = useState('');
    const [savingDefault, setSavingDefault] = useState(false);
    const [query, setQuery] = useState('');

    const load = async () => {
        try {
            const res = await adminService.getCommissionOverview();
            if (res?.success) {
                setData(res);
                setDefaultInput(String(res.defaultCommission));
                onOverview?.(res);
            }
        } catch {
            toast.error('Could not load commissions');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const saveDefault = async () => {
        const num = Number(defaultInput);
        if (!Number.isFinite(num) || num < 0 || num > 100) {
            toast.error('Enter a percentage between 0 and 100');
            return;
        }
        setSavingDefault(true);
        try {
            await adminService.updatePlatformSettings({ defaultCommission: num });
            toast.success('Default commission saved');
            await load();
        } catch {
            toast.error('Could not save the default commission');
        } finally {
            setSavingDefault(false);
        }
    };

    const onSaved = (id, commission) =>
        setData((prev) => (prev ? { ...prev, properties: prev.properties.map((p) => (p._id === id ? { ...p, commission } : p)) } : prev));

    const rows = useMemo(() => {
        const q = query.trim().toLowerCase();
        const list = data?.properties || [];
        return q ? list.filter((p) => [p.propertyName, p.partnerName, p.city].some((v) => String(v || '').toLowerCase().includes(q))) : list;
    }, [data, query]);

    return (
        <div className="bg-white border border-neutral-900/[0.08] rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-neutral-100 bg-neutral-50 flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h3 className="font-medium text-neutral-900 text-sm flex items-center gap-2">
                        <Percent size={16} /> Commission
                    </h3>
                    <p className="text-xs text-neutral-500 mt-0.5">
                        The platform default applies to every property without its own rate. Changes apply to new bookings.
                    </p>
                </div>
                <div className="flex items-end gap-2">
                    <label className="text-xs text-neutral-600">
                        Default commission (%)
                        <input
                            type="number"
                            min="0"
                            max="100"
                            value={defaultInput}
                            onChange={(e) => setDefaultInput(e.target.value)}
                            className="mt-1 block w-28 rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-sm tabular-nums outline-none focus:border-neutral-400"
                        />
                    </label>
                    <button
                        type="button"
                        onClick={saveDefault}
                        disabled={savingDefault || loading}
                        className="rounded-md bg-neutral-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
                    >
                        {savingDefault ? 'Saving…' : 'Save default'}
                    </button>
                </div>
            </div>

            {loading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-neutral-500">
                    <Loader2 size={16} className="animate-spin" /> Loading…
                </div>
            ) : (
                <>
                    <div className="px-6 py-3 border-b border-neutral-100">
                        <label className="relative block max-w-xs">
                            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400" />
                            <input
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder="Find a property"
                                className="w-full rounded-md border border-neutral-200 py-1.5 pl-8 pr-2 text-xs outline-none focus:border-neutral-400"
                            />
                        </label>
                    </div>
                    <div className="max-h-[420px] overflow-y-auto">
                        <table className="w-full text-left">
                            <thead className="sticky top-0 bg-white text-xs text-neutral-500">
                                <tr>
                                    <th className="px-4 py-2 font-medium">Property</th>
                                    <th className="px-4 py-2 font-medium">Current</th>
                                    <th className="px-4 py-2 font-medium">Set a rate for this property</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-neutral-100">
                                {rows.map((p) => (
                                    <PropertyRow key={p._id} property={p} defaultRate={data.defaultCommission} onSaved={onSaved} />
                                ))}
                                {rows.length === 0 ? (
                                    <tr>
                                        <td colSpan="3" className="px-4 py-8 text-center text-sm text-neutral-500">No properties</td>
                                    </tr>
                                ) : null}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
}

export { currency as formatCommissionCurrency };
