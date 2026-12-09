
import uuid

from sqlalchemy import Boolean, Column, Date, DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.sql import func

from app.core.database import Base


class Company(Base):
    __tablename__ = "companies"

    id = Column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
        index=True,
    )

    name = Column(String(255), nullable=False, unique=True, index=True)
    description = Column(Text, nullable=True)
    skills_wanted = Column(JSON, nullable=True)
    internship_positions = Column(JSON, nullable=True)
    address = Column(String(500), nullable=True)
    contact_person = Column(String(100), nullable=True)
    contact_email = Column(String(255), nullable=True)
    contact_phone = Column(String(20), nullable=True)
    industry = Column(String(100), nullable=True)
    website = Column(String(255), nullable=True)
    ustp_coverage = Column(String(255), nullable=True)
    nature_of_partnership = Column(String(255), nullable=True)
    moa_notarized = Column(Boolean, nullable=True)
    moa_notarized_at = Column(Date, nullable=True)
    moa_notarized_year = Column(Integer, nullable=True)
    moa_effectivity_years = Column(Integer, nullable=True)

    is_active = Column(Boolean, nullable=False, default=True)
    is_moa_signed = Column(Boolean, nullable=False, default=False)

    # MOA management
    moa_reference = Column(String(120), nullable=True)
    moa_signed_at = Column(Date, nullable=True)
    moa_effective_at = Column(Date, nullable=True)
    moa_expires_at = Column(Date, nullable=True)

    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(
        DateTime,
        server_default=func.now(),
        onupdate=func.now(),
    )


    @property
    def moa_signed_and_notarized(self) -> bool:
        return bool(self.is_moa_signed and self.moa_notarized)


class CompanyMOAAlertReceipt(Base):
    __tablename__ = 'company_moa_alert_receipts'

    company_id = Column(String(36), ForeignKey('companies.id', ondelete='CASCADE'), primary_key=True)
    expires_at = Column(Date, primary_key=True)
    stage = Column(String(12), primary_key=True)
