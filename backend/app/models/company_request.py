"""Student requests for internship hosts and Career Center decisions."""
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, String, text

from app.core.database import Base


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class CompanyRequest(Base):
    __tablename__ = "company_requests"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid4()))
    student_id = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    company_name = Column(String(255), nullable=False)
    company_key = Column(String(64), nullable=False)
    address = Column(String(500), nullable=False)
    contact_person = Column(String(100), nullable=True)
    contact_email = Column(String(255), nullable=True)
    contact_phone = Column(String(40), nullable=True)
    reason = Column(String(500), nullable=False)
    academic_year = Column(String(9), nullable=False)
    semester = Column(String(1), nullable=False)
    status = Column(String(24), nullable=False, default="under_review")
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True)
    review_note = Column(String(500), nullable=True)
    reviewed_by = Column(String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    notified_status = Column(String(24), nullable=True)
    version = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow)

    __table_args__ = (
        CheckConstraint("status IN ('under_review','awaiting_moa','linked','declined')", name="ck_company_request_status"),
        Index("uq_company_request_open", "student_id", "academic_year", "semester", "company_key", unique=True,
              postgresql_where=text("status <> 'declined'"), sqlite_where=text("status <> 'declined'")),
        Index("ix_company_request_term_status", "academic_year", "semester", "status"),
    )
