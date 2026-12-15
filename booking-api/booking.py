"""One authenticated tenant per request, one booking per successful command."""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Self
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, model_validator
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Engine,
    String,
    UniqueConstraint,
    func,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import ExcludeConstraint, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Booking(Base):
    __tablename__ = "booking"

    tenant: Mapped[UUID] = mapped_column(primary_key=True)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    key: Mapped[str] = mapped_column(String(80))
    resource: Mapped[UUID]
    start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    cancelled: Mapped[bool] = mapped_column(default=False)

    __table_args__ = (
        UniqueConstraint("tenant", "key"),
        CheckConstraint('"end" > start'),
        ExcludeConstraint(
            ("tenant", "="),
            ("resource", "="),
            (func.tstzrange(start, end, "[)"), "&&"),
            where=text("NOT cancelled"),
            name="no_overlap",
        ),
    )


class Slot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resource: UUID
    start: AwareDatetime
    end: AwareDatetime

    @model_validator(mode="after")
    def positive_duration(self) -> Self:
        try:
            start = self.start.astimezone(UTC)
            end = self.end.astimezone(UTC)
        except OverflowError as exc:
            raise ValueError("Date outside the supported UTC range") from exc
        if end <= start:
            raise ValueError("End must follow start")
        return self


class Receipt(BaseModel):
    id: UUID


class BookingView(Slot, Receipt):
    cancelled: bool


RequestKey = Annotated[str, Header(alias="Idempotency-Key", pattern=r"^[A-Za-z0-9._:-]{1,80}$")]


def lookup(db: Session, tenant: UUID, booking_id: UUID) -> Booking:
    booking = db.get(Booking, (tenant, booking_id))
    if booking is None:
        raise HTTPException(404, "not_found")
    return booking


def create_app(engine: Engine, authenticated_tenant: Callable[[], UUID]) -> FastAPI:
    app = FastAPI()
    Tenant = Annotated[UUID, Depends(authenticated_tenant)]

    @app.post("/bookings", status_code=201)
    def reserve(slot: Slot, key: RequestKey, tenant: Tenant) -> Receipt:
        with Session(engine) as db, db.begin():
            created = db.scalar(
                insert(Booking)
                .values(tenant=tenant, key=key, **slot.model_dump())
                .on_conflict_do_nothing()
                .returning(Booking.id)
            )
            if created is not None:
                return Receipt(id=created)

            # READ COMMITTED gives this statement a fresh snapshot after a racing insert.
            prior = db.scalar(select(Booking).filter_by(tenant=tenant, key=key))
            if prior is None:
                raise HTTPException(409, "slot_taken")
            if Slot.model_validate(prior, from_attributes=True) != slot:
                raise HTTPException(409, "key_reused")
            return Receipt(id=prior.id)

    @app.get("/bookings/{booking_id}")
    def read(booking_id: UUID, tenant: Tenant) -> BookingView:
        with Session(engine) as db:
            return BookingView.model_validate(
                lookup(db, tenant, booking_id), from_attributes=True
            )

    @app.delete("/bookings/{booking_id}", status_code=204)
    def cancel(booking_id: UUID, tenant: Tenant) -> None:
        with Session(engine) as db, db.begin():
            # Keep the receipt. A delayed retry must never bring a cancelled booking back.
            lookup(db, tenant, booking_id).cancelled = True

    return app
