import argparse
import json
from .index import Index
from .crawl import crawl

parser = argparse.ArgumentParser(description='GISOGD documentation index')
parser.add_argument('--db',default='documentation.db')
sub = parser.add_subparsers(dest='command',required=True)
update = sub.add_parser('index')
update.add_argument('--max-pages',type=int)
update.add_argument('--delay',type=float,default=2)
search = sub.add_parser('search')
search.add_argument('query')
a = parser.parse_args()
if a.command == 'index':
    if a.max_pages is not None and a.max_pages < 1:
        parser.error('--max-pages must be positive')
    result = crawl(a.db,a.max_pages,a.delay)
else:
    index = Index(a.db)
    try: result = index.search(a.query)
    finally: index.db.close()
print(json.dumps(result,ensure_ascii=False,indent=2))
