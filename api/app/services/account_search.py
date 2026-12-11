"""Public display-name search shared by the people and invitation pickers."""
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, load_only

from ..db.models import User


def fold_name(name: str) -> str:
    return " ".join(name.split()).casefold()


def _search_rank(name: str, needle: str) -> int:
    """0 = the name starts with the query, 1 = a later word does, 2 = it occurs inside."""
    if name.startswith(needle):
        return 0
    if any(word.startswith(needle) for word in name.split()):
        return 1
    return 2


def search_accounts(db: Session, viewer_id: int, needle: str, limit: int) -> list[User]:
    """Match a folded query, treating % and _ literally on every SQL dialect."""
    # A private server has few users. Python casefold handles names such as
    # Özlem and Straße consistently where database LOWER / LIKE would differ.
    candidates = db.scalars(
        select(User)
        .options(load_only(User.id, User.display_name, User.avatar_url))
        .where(
            User.id != viewer_id,
            User.display_name.is_not(None),
            or_(User.is_approved.is_(True), User.is_admin.is_(True)),
        )
    )
    ranked: list[tuple[int, str, int, User]] = []
    for user in candidates:
        if user.display_name is None:
            raise RuntimeError(f"Display-name search returned user {user.id} without a name")
        folded = fold_name(user.display_name)
        if needle in folded:
            ranked.append((_search_rank(folded, needle), folded, user.id, user))
    ranked.sort(key=lambda hit: hit[:3])
    return [hit[3] for hit in ranked[:limit]]
