import { MessageCircle, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../../lib/api";
import { formatLastSeen } from "../../lib/format";
import { useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";

export function ContactsPanel() {
  const navigate = useNavigate();
  const online = useChat((s) => s.online);
  const lastSeen = useChat((s) => s.lastSeen);
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState(null);
  const q = useDeferredValue(query.trim().toLowerCase());

  useEffect(() => {
    api("/users?limit=100")
      .then(({ users }) => setUsers(users))
      .catch((err) => {
        setUsers([]);
        toast.error("Couldn't load contacts", err.message);
      });
  }, []);

  const list = useMemo(() => {
    const filtered = (users || []).filter((u) => !q || u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
    return filtered.sort((a, b) => Number(Boolean(online[b._id])) - Number(Boolean(online[a._id])));
  }, [users, q, online]);
  const onlineCount = list.filter((u) => online[u._id]).length;

  async function open(u) {
    try {
      const id = await useChat.getState().openDirect(u._id);
      navigate(`/c/${id}`);
    } catch (err) {
      toast.error("Couldn't start the chat", err.message);
    }
  }

  return (
    <div className="side">
      <header className="side-head">
        <h1>
          Contacts <span className="head-count">{users?.length ?? ""}</span>
        </h1>
      </header>
      <div className="side-tools">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search contacts</span>
          <input className="input" placeholder="Search people" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="side-scroll scroll">
        {onlineCount > 0 && <h2 className="side-label">{onlineCount} online now</h2>}
        <ul className="chat-rows">
          {list.map((u) => (
            <li key={u._id}>
              <button className="chat-row contact-row" onClick={() => open(u)}>
                <UserAvatar user={u} size={46} online={Boolean(online[u._id])} />
                <span className="chat-row-main">
                  <span className="chat-row-top">
                    <strong>{u.displayName}</strong>
                  </span>
                  <span className="chat-row-bottom">
                    <span className={`preview ${online[u._id] ? "is-online" : ""}`}>
                      {online[u._id] ? "Online" : u.bio || formatLastSeen(lastSeen[u._id] || u.lastSeen)}
                    </span>
                  </span>
                </span>
                <MessageCircle size={18} className="row-action" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        {users && !list.length && (
          <div className="empty">
            <h3>{q ? `No one matches “${query.trim()}”` : "No one else is here yet"}</h3>
            <p>{q ? "Check the spelling or try their username." : "Invite a teammate to create an account."}</p>
          </div>
        )}
      </div>
    </div>
  );
}
