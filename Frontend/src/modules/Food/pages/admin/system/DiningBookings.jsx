import { useEffect, useState } from "react"
import { Search, UtensilsCrossed, Loader2, Star } from "lucide-react"
import { adminAPI } from "@food/api"
import AdminListPagination from "@food/components/admin/AdminListPagination"
import { useAdminAutoRefresh } from "@food/hooks/useAdminAutoRefresh"

/*
 * Every table booking across restaurants. Admins had no view of dining
 * bookings at all: only the restaurant panel listed them, one outlet at a time.
 */

const STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "accepted", label: "Accepted" },
  { value: "checked-in", label: "Checked in" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "rejected", label: "Rejected" },
]

const STATUS_STYLE = {
  pending: "bg-amber-50 text-amber-800 border-amber-200",
  accepted: "bg-sky-50 text-sky-800 border-sky-200",
  confirmed: "bg-sky-50 text-sky-800 border-sky-200",
  "checked-in": "bg-indigo-50 text-indigo-800 border-indigo-200",
  completed: "bg-emerald-50 text-emerald-800 border-emerald-200",
  cancelled: "bg-neutral-100 text-neutral-600 border-neutral-200",
  rejected: "bg-red-50 text-red-700 border-red-200",
}

const formatDate = (value) => {
  if (!value) return "—"
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
}

const statusLabel = (status) => STATUS_TABS.find((t) => t.value === status)?.label || status || "—"

export default function DiningBookings() {
  const [status, setStatus] = useState("all")
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [data, setData] = useState({ bookings: [], total: 0, statusCounts: {} })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350)
    return () => clearTimeout(t)
  }, [searchInput])

  const load = async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true)
      const res = await adminAPI.getDiningBookings({ status, search: search || undefined, page, limit: pageSize })
      const payload = res?.data?.data || {}
      setData({
        bookings: Array.isArray(payload.bookings) ? payload.bookings : [],
        total: Number(payload.total) || 0,
        statusCounts: payload.statusCounts || {},
      })
      setError("")
    } catch (err) {
      if (!silent) setError(err?.response?.data?.message || "Could not load dining bookings")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, search, page, pageSize])

  useAdminAutoRefresh(() => load({ silent: true }))

  const allCount = Object.values(data.statusCounts).reduce((sum, n) => sum + (Number(n) || 0), 0)

  return (
    <div className="min-h-screen bg-neutral-50 p-4 lg:p-6">
      <div className="mb-6 rounded-xl border border-neutral-900/[0.08] bg-white p-6">
        <h1 className="text-2xl font-medium text-neutral-900">Dining bookings</h1>
        <p className="mt-2 text-sm text-neutral-500">Table bookings made by customers at every dining restaurant.</p>
      </div>

      <div className="rounded-xl border border-neutral-900/[0.08] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 p-4">
          <div className="flex flex-wrap gap-2">
            {STATUS_TABS.map((tab) => {
              const count = tab.value === "all" ? allCount : Number(data.statusCounts[tab.value] || 0)
              const active = status === tab.value
              return (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => {
                    setStatus(tab.value)
                    setPage(1)
                  }}
                  className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                    active ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-200 text-neutral-700 hover:bg-neutral-50"
                  }`}
                >
                  {tab.label}
                  <span className={`ml-1.5 tabular-nums ${active ? "text-white/70" : "text-neutral-400"}`}>{count}</span>
                </button>
              )
            })}
          </div>
          <label className="relative block w-full sm:w-72">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value)
                setPage(1)
              }}
              placeholder="Booking ID, restaurant or guest"
              className="w-full rounded-lg border border-neutral-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-neutral-400"
            />
          </label>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-neutral-500">
            <Loader2 size={16} className="animate-spin" /> Loading bookings…
          </div>
        ) : error ? (
          <div className="py-16 text-center text-sm text-red-600">{error}</div>
        ) : data.bookings.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-16 text-center">
            <UtensilsCrossed size={28} className="text-neutral-300" />
            <p className="text-sm text-neutral-600">No dining bookings{status !== "all" ? ` with status "${statusLabel(status)}"` : ""}.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-neutral-50 text-xs text-neutral-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Booking</th>
                  <th className="px-4 py-3 font-medium">Restaurant</th>
                  <th className="px-4 py-3 font-medium">Guest</th>
                  <th className="px-4 py-3 font-medium">Date &amp; slot</th>
                  <th className="px-4 py-3 font-medium text-right">Guests</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.bookings.map((b) => (
                  <tr key={b.id} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium text-neutral-900">#{b.bookingId}</div>
                      <div className="text-xs text-neutral-500">Booked {formatDate(b.createdAt)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-neutral-900">{b.restaurantName}</div>
                      {b.restaurantArea ? <div className="text-xs text-neutral-500">{b.restaurantArea}</div> : null}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-neutral-900">{b.guestName}</div>
                      {b.guestPhone ? <div className="text-xs text-neutral-500">{b.guestPhone}</div> : null}
                      {b.specialRequest ? <div className="mt-1 max-w-[220px] text-xs text-neutral-500">“{b.specialRequest}”</div> : null}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-neutral-900">{formatDate(b.date)}</div>
                      <div className="text-xs text-neutral-500">{b.timeSlot}</div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-neutral-900">{b.guests}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs ${STATUS_STYLE[b.status] || STATUS_STYLE.cancelled}`}>
                        {statusLabel(b.status)}
                      </span>
                      {b.cancelledBy ? <div className="mt-1 text-xs text-neutral-500">by {b.cancelledBy}</div> : null}
                      {b.review ? (
                        <div className="mt-1 flex items-center gap-1 text-xs text-neutral-600">
                          <Star size={12} className="fill-amber-400 text-amber-400" /> {b.review.rating}/5
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="border-t border-neutral-100 p-4">
          <AdminListPagination
            currentPage={page}
            pageSize={pageSize}
            totalItems={data.total}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
            itemLabel="bookings"
            pageSizeOptions={[25, 50, 100]}
          />
        </div>
      </div>
    </div>
  )
}
