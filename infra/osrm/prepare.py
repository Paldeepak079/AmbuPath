"""Create the compact, redistributable New Delhi regional extract and map layers.
Usage: python infra/osrm/prepare.py path/to/NewDelhi.osm.pbf
Dependency: osmium 4.x. OSM contributors, ODbL 1.0. See NOTICE.md.
"""
import sys, pathlib, json, gzip, osmium
src = sys.argv[1]
root = pathlib.Path(__file__).resolve().parents[2]
dest = root/'infra/osrm/delhi.osm.pbf'
area = (77.159, 28.542, 77.282, 28.681)
def inside(x,y):
    a,b,c,d=area
    return a<x<c and b<y<d

def collect():
    features=[]
    roads=set('motorway motorway_link trunk trunk_link primary primary_link secondary secondary_link tertiary tertiary_link residential service living_street unclassified'.split())
    big=set('motorway trunk primary secondary tertiary'.split())
    def add(kind,geom,coords,**attrs):
        features.append(dict(type='Feature',properties=dict(k=kind,**attrs),geometry=dict(type=geom,coordinates=coords)))
    with osmium.BackReferenceWriter(str(dest),ref_src=src,overwrite=True,remove_tags=False) as out:
        for w in osmium.FileProcessor(src).with_locations().with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
            t=w.tags
            road=t.get('highway','')
            if road not in roads and not any(key in t for key in ['leisure','natural','building','waterway','landuse','railway']): continue
            xy=[[round(n.lon,6),round(n.lat,6)] for n in w.nodes if n.location.valid()]
            if len(xy)<2 or not any(inside(*p) for p in xy): continue
            if road in roads:
                out.add(w)
                ids.add(w.id)
                if road=='service' and not t.get('name'): continue
                label=t.get('name:en',t.get('name','')) if road in big else ''
                level = 3 if road in ['motorway','trunk','primary'] else 2 if road in big else 1 if road.endswith('link') else 0
                add('road','LineString',xy,r=level,n=label)
            elif t.get('railway')=='rail': add('rail','LineString',xy)
            elif t.get('waterway')=='river': add('river','LineString',xy)
            elif len(xy)>=4 and xy[0]==xy[-1]:
                if t.get('leisure') in ['park','garden','golf_course','pitch','stadium'] or t.get('landuse') in ['grass','forest','recreation_ground'] or t.get('natural') in ['wood','scrub','grassland']: add('park','Polygon',[xy])
                elif t.get('natural')=='water': add('water','Polygon',[xy])
                elif 'building' in t and 77.187<xy[0][0]<77.259 and 28.56<xy[0][1]<28.656:
                    try: height=float(t.get('height')) if 'height' in t else float(t.get('building:levels','3'))*3
                    except (TypeError,ValueError): height=9
                    if max(p[0] for p in xy)-min(p[0] for p in xy)>.00019 or height>12:
                        add('building','Polygon',[xy],h=min(110,max(3,height)))
        for r in osmium.FileProcessor(src,osmium.osm.RELATION):
            if r.tags.get('type')=='restriction' and any(m.type=='w' and m.ref in ids for m in r.members): out.add(r)
    with gzip.open(root/'infra/osrm/map.json.gz','wt',encoding='utf8') as f:
        json.dump(dict(type='FeatureCollection',features=features),f,separators=(',',':'),ensure_ascii=False)
    print(len(features),'features',dest.stat().st_size,'routing bytes')
if __name__=='__main__':
    ids=set()
    collect()
