/*
 * Whether the outlet is open right now by its outlet timings.
 * { dayClosed, withinTimings }: a day marked closed is closed all day; a day
 * with no timings (or no hours set) counts as open. Shared by the status
 * screen and the header's Online/Offline tag so the two never disagree.
 */
export function outletOpenNow(outletTimings, now = new Date()) {
  const day = now.toLocaleDateString('en-US', { weekday: 'long' });
  const dayData = outletTimings?.[day];
  if (!dayData) return { dayClosed: false, withinTimings: true };
  if (dayData.isOpen === false) return { dayClosed: true, withinTimings: false };
  if (!dayData.openingTime || !dayData.closingTime) return { dayClosed: false, withinTimings: true };

  const toMinutes = (hhmm) => {
    const [h, m] = String(hhmm).split(':').map(Number);
    return h * 60 + m;
  };
  const current = now.getHours() * 60 + now.getMinutes();
  const open = toMinutes(dayData.openingTime);
  const close = toMinutes(dayData.closingTime);
  const withinTimings = close > open ? current >= open && current <= close : current >= open || current <= close;
  return { dayClosed: false, withinTimings };
}
