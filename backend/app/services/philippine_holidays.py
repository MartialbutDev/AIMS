"""Proclaimed nationwide dates used as suggestions for company attendance."""
from datetime import date
from typing import Literal

REGULAR = 'regular'
SPECIAL = 'special_non_working'
WORKING = 'special_working'
HOLIDAY_KIND = Literal['regular', 'special_non_working', 'special_working']


def year_entries(year, lunar_new_year, holy_week, heroes_day):
    maundy, friday, saturday = holy_week
    return {
        date(year, 1, 1): ("New Year's Day", REGULAR),
        date(year, *lunar_new_year): ('Chinese New Year', SPECIAL),
        date(year, 2, 25): ('EDSA People Power Revolution Anniversary', WORKING),
        date(year, *maundy): ('Maundy Thursday', REGULAR),
        date(year, *friday): ('Good Friday', REGULAR),
        date(year, *saturday): ('Black Saturday', SPECIAL),
        date(year, 4, 9): ('Araw ng Kagitingan', REGULAR),
        date(year, 5, 1): ('Labor Day', REGULAR),
        date(year, 6, 12): ('Independence Day', REGULAR),
        date(year, 8, 21): ('Ninoy Aquino Day', SPECIAL),
        date(year, 8, heroes_day): ('National Heroes Day', REGULAR),
        date(year, 11, 1): ("All Saints' Day", SPECIAL),
        date(year, 11, 2): ("All Souls' Day", SPECIAL),
        date(year, 11, 30): ('Bonifacio Day', REGULAR),
        date(year, 12, 8): ('Immaculate Conception', SPECIAL),
        date(year, 12, 24): ('Christmas Eve', SPECIAL),
        date(year, 12, 25): ('Christmas Day', REGULAR),
        date(year, 12, 30): ('Rizal Day', REGULAR),
        date(year, 12, 31): ('Last Day of the Year', SPECIAL),
    }


# Proclamations 1006 and 1427 (annual calendar), 1189 and 1264 (Eid 2026).
# Add dates declared separately only once their proclamations are published.
NATIONAL_HOLIDAYS = {
    **year_entries(2026, (2, 17), ((4, 2), (4, 3), (4, 4)), 31),
    date(2026, 3, 20): ("Eid'l Fitr", REGULAR),
    date(2026, 5, 27): ("Eid'l Adha", REGULAR),
    **year_entries(2027, (2, 6), ((3, 25), (3, 26), (3, 27)), 30),
}
