// The URL is usable by anyone. Keep it out of screenshots and error text.
export const recordLinkMask = page => page.locator('input[readonly][value*="/s/cost/"]');
export const redactRecordLinks = text => text.replace(/(?:https?:\/\/[^/\s]+)?\/s\/cost\/[a-z0-9_-]+/gi, "[record link]");

export function liveRecordLink(link, visible, origin) {
  return link.is_public === true && link.share_status === "active" && link.share_ended_at === null &&
    link.share_url?.startsWith("/s/cost/") && visible === origin + link.share_url &&
    link.share_shows?.include_cad === false && link.share_shows.include_cost === false;
}

export function retiredRecordLink(id, link, patch, detail, ...otherReads) {
  return Number.isFinite(Date.parse(patch.share_ended_at)) && !("share_shows" in patch) &&
    [patch, detail, ...otherReads].every(row =>
      row?.id === id && row.approval_status === "unreviewed" && row.approved_at === null &&
      row.is_public === false && row.share_status === "off" && row.share_url === null &&
      row.share_ended_at === patch.share_ended_at && row.share_end_date_added === false &&
      row.share_created_at === link.share_created_at && row.share_expires_at === link.share_expires_at);
}
