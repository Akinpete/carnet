import { Link } from "react-router";
import { AskIcon } from "./icons.tsx";
import s from "./Shell.module.css";

/** Ask, from the header of each main screen on phones (M6: no fifth tab). The desktop sidebar has its own. */
export function AskLink() {
  return (
    <Link to="/ask" className={s.askLink} aria-label="Ask">
      <AskIcon />
      <span>Ask</span>
    </Link>
  );
}
