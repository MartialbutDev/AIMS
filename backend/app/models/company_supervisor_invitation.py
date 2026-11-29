"""Company supervisor invitations and their access audit history."""
from uuid import uuid4

from sqlalchemy import Column, DateTime, ForeignKey, Index, String, UniqueConstraint

from app.core.database import Base


class CompanySupervisorInvitation(Base):
    __tablename__ = "company_supervisor_invitations"
    __table_args__ = (
        UniqueConstraint("company_id", "email", name="uq_company_supervisor_invite_email"),
    )

    id = Column(String(36), primary_key=True, default=lambda: str(uuid4()))
    company_id = Column(String(36), ForeignKey("companies.id"), nullable=False)
    email = Column(String(255), nullable=False)
    first_name = Column(String(100), nullable=False)
    last_name = Column(String(100), nullable=False)
    token_digest = Column(String(64), unique=True)
    issued_at = Column(DateTime, nullable=False)
    expires_at = Column(DateTime, nullable=False)


class CompanySupervisorAccessEvent(Base):
    __tablename__ = "company_supervisor_access_events"
    __table_args__ = (Index("ix_company_supervisor_access_events_company", "company_id", "occurred_at"),)

    id = Column(String(36), primary_key=True, default=lambda: str(uuid4()))
    company_id = Column(String(36), ForeignKey("companies.id"), nullable=False)
    actor_id = Column(String(36), ForeignKey("users.id", ondelete="SET NULL"))
    actor_name = Column(String(302), nullable=False)
    action = Column(String(25), nullable=False)
    subject_email = Column(String(255), nullable=False)
    occurred_at = Column(DateTime, nullable=False)
