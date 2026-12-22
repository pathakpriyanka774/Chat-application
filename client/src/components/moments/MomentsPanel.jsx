import { Eye, ImagePlus, MessageCircle, Plus, Type } from "lucide-react";
import { formatRelative, plural } from "../../lib/format";
import { useMoments } from "../../store/moments";
import { MomentRing } from "./MomentRing";
import { useMomentGroups } from "./useMomentGroups";

/** The Moments screen: mine on top, then the people I chat with, new before seen. */
export function MomentsPanel() {
  const { user, mine, others } = useMomentGroups();
  const { open, compose } = useMoments.getState();
  const ids = others.map((g) => g.owner._id);
  const fresh = others.filter((g) => g.unseen);
  const seen = others.filter((g) => !g.unseen);
  const views = mine?.items.reduce((n, m) => n + (m.viewCount ?? 0), 0) ?? 0;
  const comments = mine?.items.reduce((n, m) => n + (m.commentCount ?? 0), 0) ?? 0;
  const latestMine = mine?.items.at(-1);

  const row = (g) => (
    <li key={g.owner._id}>
      <button className="moment-row" onClick={() => open(ids, g.owner._id)}>
        <MomentRing user={g.owner} size={50} seen={g.items.map((m) => m.seen)} />
        <span className="moment-row-text">
          <strong>{g.owner.displayName}</strong>
          <small>{formatRelative(g.latest)}</small>
        </span>
        {g.unseen > 0 && <span className="moment-new">{g.unseen}</span>}
      </button>
    </li>
  );

  return (
    <div className="side moments-panel">
      <header className="side-head">
        <h1>Moments {others.length > 0 && <span className="head-count">{others.length}</span>}</h1>
        <div className="side-actions">
          <button className="icon-btn" onClick={() => compose("text")} aria-label="Write a moment" title="Write a moment">
            <Type size={19} />
          </button>
          <button className="icon-btn" onClick={() => compose("media")} aria-label="Share a photo or video" title="Photo or video">
            <ImagePlus size={19} />
          </button>
        </div>
      </header>

      <div className="side-scroll scroll">
        <section className="my-moment" aria-label="My moment">
          <button className="moment-row" onClick={() => (mine ? open([user._id], user._id, mine.items[0]._id) : compose("text"))}>
            <span className="my-moment-ring">
              <MomentRing user={user} size={50} seen={mine ? mine.items.map(() => false) : []} />
              {!mine && (
                <span className="my-moment-plus" aria-hidden="true">
                  <Plus size={13} strokeWidth={3} />
                </span>
              )}
            </span>
            <span className="moment-row-text">
              <strong>My moment</strong>
              <small>{mine ? `${plural(mine.items.length, "moment")}, latest ${formatRelative(latestMine.createdAt)}` : "Share a photo, video or a few words"}</small>
            </span>
          </button>
          {mine && (
            <span className="my-moment-stats">
              <button onClick={() => open([user._id], user._id, latestMine._id, "views")} aria-label={`${plural(views, "view")}. Show who`} title="Views">
                <Eye size={16} /> {views}
              </button>
              <button onClick={() => open([user._id], user._id, latestMine._id, "comments")} aria-label={`${plural(comments, "comment")}. Show them`} title="Comments">
                <MessageCircle size={16} /> {comments}
              </button>
            </span>
          )}
        </section>

        {fresh.length > 0 && <h2 className="side-label">New</h2>}
        {fresh.length > 0 && <ul className="moment-rows">{fresh.map(row)}</ul>}
        {seen.length > 0 && <h2 className="side-label">Seen</h2>}
        {seen.length > 0 && <ul className="moment-rows">{seen.map(row)}</ul>}
        {!others.length && (
          <div className="empty">
            <h3>No moments yet</h3>
            <p>When people you chat with share a photo, video or a few words, it shows up here for a day.</p>
          </div>
        )}
      </div>
    </div>
  );
}
