"""Validate external catalog keys and integer row IDs before I/O."""


def is_deezer_id(value: object) -> bool:
    """A numeric catalog ID that fits the app's 32-character keys."""
    return isinstance(value, str) and 0 < len(value) <= 32 and value.isascii() and value.isdecimal()


def is_row_id(value: str) -> bool:
    """Positive integer primary key representable by SQLite."""
    return is_deezer_id(value) and 0 < int(value) <= 2**63 - 1
