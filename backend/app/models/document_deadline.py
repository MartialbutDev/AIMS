"""Term-scoped document deadlines and reminder deduplication."""
from sqlalchemy import Column, Date, ForeignKey, Index, String, text

from app.core.database import Base


class DocumentDeadline(Base):
    __tablename__ = "document_deadlines"

    id = Column(String(36), primary_key=True)
    coordinator_id = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    student_id = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    academic_year = Column(String(9), nullable=False)
    semester = Column(String(1), nullable=False)
    document_type = Column(String(32), nullable=False)
    due_date = Column(Date, nullable=False)


_scope = (DocumentDeadline.coordinator_id, DocumentDeadline.academic_year,
          DocumentDeadline.semester, DocumentDeadline.document_type)
Index("uq_document_deadline_group", *_scope, unique=True,
      postgresql_where=text("student_id IS NULL"), sqlite_where=text("student_id IS NULL"))
Index("uq_document_deadline_student", *_scope, DocumentDeadline.student_id, unique=True,
      postgresql_where=text("student_id IS NOT NULL"), sqlite_where=text("student_id IS NOT NULL"))


class DocumentDeadlineReceipt(Base):
    __tablename__ = "document_deadline_receipts"

    deadline_id = Column(String(36), ForeignKey("document_deadlines.id", ondelete="CASCADE"), primary_key=True)
    student_id = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    due_date = Column(Date, primary_key=True)
    period = Column(Date, primary_key=True)
