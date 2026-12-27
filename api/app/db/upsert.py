"""Atomic inserts for keyed snapshots shared by multiple clients."""
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from .session import Base


def upsert(
    db: Session,
    model: type[Base],
    values: dict,
    *,
    key: tuple[str, ...],
    update: tuple[str, ...],
    where: ColumnElement[bool] | None = None,
) -> None:
    """Insert once. On that exact unique conflict refresh only named fields.

    An empty update keeps the existing entry. All other constraints still
    raise, and the caller owns the transaction.
    """
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        statement = sqlite.insert(model).values(**values)
    elif dialect == "postgresql":
        statement = postgresql.insert(model).values(**values)
    else:
        raise RuntimeError(f"Kein Upsert für Datenbank-Dialekt {dialect!r}.")
    if update:
        statement = statement.on_conflict_do_update(
            index_elements=key, set_={column: values[column] for column in update}, where=where
        )
    else:
        statement = statement.on_conflict_do_nothing(index_elements=key)
    db.execute(statement)
