"""Academic signing assignments and durable paper-letter history."""
from uuid import uuid4

from sqlalchemy import Column, ForeignKey, JSON, String
from app.core.database import Base


class AcademicSigners(Base):
    __tablename__ = "academic_signers"
    academic_year = Column(String(9), primary_key=True)
    semester = Column(String(1), primary_key=True)
    department_head_id = Column(String(36), ForeignKey("users.id"), nullable=False)
    dean_id = Column(String(36), ForeignKey("users.id"), nullable=False)


class FacultyLetter(Base):
    __tablename__ = "faculty_letters"
    id = Column(String(36), primary_key=True, default=lambda: str(uuid4()))
    academic_year = Column(String(9), nullable=False)
    semester = Column(String(1), nullable=False)
    coordinator_id = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    company_name = Column(String(255), nullable=False)
    data = Column(JSON, nullable=False)
