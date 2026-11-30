import os

import psycopg
from psycopg.rows import dict_row


def connect():
    return psycopg.connect(
        host=os.environ["DB_HOST"], dbname=os.environ["DB_NAME"],
        user=os.environ["DB_USER"], password=os.environ["DB_PASSWORD"], connect_timeout=3,
        row_factory=dict_row,
    )
