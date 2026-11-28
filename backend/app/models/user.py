from sqlalchemy import Column, String, Boolean, DateTime, Enum, Index, false, text
from sqlalchemy.sql import func
import enum
import uuid

# IMPORTANT: Use the same Base as app.core.database
from app.core.database import Base


class UserRole(str, enum.Enum):
    STUDENT = "student"
    COORDINATOR = "coordinator"
    DEPARTMENT_HEAD = "department_head"
    DEAN = "dean"
    CAREER_CENTER = "career_center"
    HTE_SUPERVISOR = "hte_supervisor"
    ADMIN = "admin"


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        Index("uq_active_department_head_program", "department_program", unique=True,
              postgresql_where=text("is_active AND is_department_head AND department_program IS NOT NULL"),
              sqlite_where=text("is_active AND is_department_head AND department_program IS NOT NULL")),
        Index("uq_active_signing_dean", "is_signing_dean", unique=True,
              postgresql_where=text("is_active AND is_signing_dean"),
              sqlite_where=text("is_active AND is_signing_dean")),
    )
    is_department_head = Column(Boolean, nullable=False, default=False, server_default=false())
    is_signing_dean = Column(Boolean, nullable=False, default=False, server_default=false())
    department_program = Column(String(5), nullable=True)

    id = Column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
        index=True
    )

    email = Column(
        String(255),
        unique=True,
        index=True,
        nullable=False
    )

    student_id = Column(
        String(50),
        unique=True,
        nullable=True
    )

    first_name = Column(
        String(100),
        nullable=False
    )

    # Optional middle name or initial, stored separately from first_name.
    middle_name = Column(
        String(100),
        nullable=True
    )

    last_name = Column(
        String(100),
        nullable=False
    )

    phone = Column(
        String(20),
        nullable=True
    )

    gender = Column(
        String(24),
        nullable=True
    )

    hashed_password = Column(
        String(255),
        nullable=False
    )

    role = Column(
        Enum(UserRole),
        nullable=False,
        default=UserRole.STUDENT
    )

    is_active = Column(
        Boolean,
        default=True
    )

    is_verified = Column(
        Boolean,
        default=False
    )

    # Avatar URL field
    avatar_url = Column(
        String(500),
        nullable=True
    )

    created_at = Column(
        DateTime,
        server_default=func.now()
    )

    updated_at = Column(
        DateTime,
        server_default=func.now(),
        onupdate=func.now()
    )
