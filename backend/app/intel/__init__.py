"""Operations intelligence: pure signal aggregation, advice rules and guarded actions.

The package is deliberately split so the decision logic can be tested without a
database: `signals` and `advisor` take plain dictionaries, `collect` is the only
module that talks to SQLAlchemy.
"""
