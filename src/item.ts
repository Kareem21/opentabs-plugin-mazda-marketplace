import { graphql, withProviders } from './fb-api.js';
import { detail } from './detail.js';

type Target = {
  id: string;
  story?: { id?: string; save_info?: { viewer_save_state?: string } };
  viewer_saved_state?: string;
};
type Data = { viewer?: { marketplace_product_details_page?: { target?: Target } } };
async function fetchItem(id: string, signal: AbortSignal) {
  const name = 'MarketplacePDPContainerQuery';

  const vars: Record<string, unknown> = {
    targetId: id,
    feedLocation: 'MARKETPLACE_MEGAMALL',
    feedbackSource: 56,
    scale: 1,
    enableJobEmployerActionBar: false,
    enableJobSeekerActionBar: false,
    useDefaultActor: false,
    referralCode: 'null',
    referralSurfaceString: 'search',
    shouldFetchLoggedOutSimilarListings: false,
    includePDPParityContent: false,
  };
  return graphql<Data>(name, withProviders(name, vars), signal);
}
export async function readItem(id: string, signal = AbortSignal.timeout(19000)) {
  return detail(id, await fetchItem(id, signal));
}
async function savedState(id: string, signal: AbortSignal) {
  const data = await fetchItem(id, signal);
  const target = data
    .map((x) => x.viewer?.marketplace_product_details_page?.target)
    .find((x) => x?.id === id);
  const story = target?.story;
  return { storyId: story?.id, state: story?.save_info?.viewer_save_state ?? target?.viewer_saved_state };
}
export async function setSaved(id: string, save: boolean) {
  const signal = AbortSignal.timeout(19000);
  const before = await savedState(id, signal);
  const desired = save ? 'SAVED' : 'NOT_SAVED';
  if (before.state === desired) return { item_id: id, status: save ? 'already_saved' : 'already_unsaved' };
  if (before.state !== (save ? 'NOT_SAVED' : 'SAVED')) throw Error('Cannot verify current save state');
  const action = save ? 'Save' : 'Unsave';
  const kind = before.storyId ? 'Story' : 'NonStory';
  const input = {
    save_mechanism: 'SAVED_ADD',
    save_surface: 'MARKETPLACE_PRODUCT_DETAILS',
    ...(before.storyId
      ? { story_id: before.storyId }
      : { node_id: id, ...(save ? { save_action: 'SAVE' } : {}) }),
  };
  try {
    await graphql('useCometMarketplace' + action + 'As' + kind + 'Mutation', { input }, signal);
    if ((await savedState(id, signal)).state === desired)
      return { item_id: id, status: save ? 'saved' : 'unsaved' };
  } catch {
    // A timeout can occur after the write has committed. Never repeat a write.
  }
  return { item_id: id, status: 'unconfirmed' };
}
