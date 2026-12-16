// fundraising_campaigns.goal_reached_at (migration 005): the moment the
// campaign's completed donations first reached its goal. Feeds the inbox item
// "🎉 {campaign} reached its goal" for its donors and its creator.
//
// The time is computed the same way as the migration's backfill: completed
// donations in completion order (completed_at, else created_at; then id), the
// completion time of the one whose running total first reaches goal_amount.
// It is written with a conditional UPDATE (… WHERE goal_reached_at IS NULL), so
// concurrent donations set it once, and every writer would compute the same
// value anyway. Before the migration this does nothing (no query, no log).
const supabase = require('../config/supabase');
const caps = require('./schemaCaps');
const { logError } = require('./http');

const PAGE_SIZE = 1000; // PostgREST max rows per request

const cents = (v) => Math.round((Number(v) || 0) * 100);
const doneAt = (d) => d.completed_at || d.created_at;

/**
 * Completed donations of one campaign → the completion time (as stored) of the
 * donation that first took the running total to `goalAmount`, or null.
 */
const goalCrossingTime = (donations, goalAmount) => {
  const goal = cents(goalAmount);
  if (!(goal > 0)) return null;
  const ordered = (donations || [])
    .filter((d) => d && Number.isFinite(Date.parse(doneAt(d))))
    .map((d) => ({ d, ms: Date.parse(doneAt(d)) }))
    .sort((a, b) => (a.ms - b.ms) || (a.d.id < b.d.id ? -1 : a.d.id > b.d.id ? 1 : 0));
  let total = 0;
  for (const { d } of ordered) {
    total += cents(d.amount);
    if (total >= goal) return doneAt(d);
  }
  return null;
};

const completedDonations = async (campaignId) => {
  const out = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('donations')
      .select('id, amount, completed_at, created_at')
      .eq('campaign_id', campaignId)
      .eq('status', 'completed')
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return out;
  }
};

/**
 * Set goal_reached_at for `campaignId` if its completed donations reach the
 * goal and it is not set yet. Best effort: never throws.
 * Resolves to the time it set, or null (nothing to do, already set by someone
 * else, not migrated, or an error that was logged).
 */
const markGoalReached = async (campaignId) => {
  if (!campaignId) return null;
  try {
    if ((await caps.has('goalReached')) === false) return null;
    const { data: campaign, error } = await supabase
      .from('fundraising_campaigns')
      .select('id, goal_amount, goal_reached_at')
      .eq('id', campaignId)
      .maybeSingle();
    if (error) throw error;
    if (!campaign || campaign.goal_reached_at) return null;

    const at = goalCrossingTime(await completedDonations(campaignId), campaign.goal_amount);
    if (!at) return null;

    const { data: updated, error: updateError } = await supabase
      .from('fundraising_campaigns')
      .update({ goal_reached_at: at })
      .eq('id', campaignId)
      .is('goal_reached_at', null)
      .select('id');
    if (updateError) throw updateError;
    return updated && updated.length ? at : null;
  } catch (err) {
    if (caps.isMissingSchema(err)) caps.markMissing('goalReached');
    else logError('markGoalReached', err);
    return null;
  }
};

module.exports = { goalCrossingTime, markGoalReached };
