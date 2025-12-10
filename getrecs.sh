curl -X GET "http://10.13.44.83:9200/idigbio-3.1.0/_search?pretty" -H 'Content-Type: application/json' -d'
{
  "query": {
    "match_all": {}
  },
  "size": 100
}'
