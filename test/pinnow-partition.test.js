import {describe,it,expect} from 'vitest';
import {geoOffset,groupSpatialBounds} from '../src/editor/lib/pinnowPartition';
describe('PINNOW static city blocks',()=>{
 it('groups whole meshes into 200m cells',()=>{
  const groups=groupSpatialBounds([{min:[1,0,1],max:[20,20,30]},{min:[201,0,1],max:[220,20,20]}]);
  expect(groups.map(g=>g.indices)).toEqual([[0],[1]]);
  expect(groups.map(g=>g.north)).toEqual([100,300]);
 });
 it('north and east shift the expected geographic axes',()=>{
  const p=geoOffset(10.77,106.7,100,100);
  expect(p.lat).toBeGreaterThan(10.77);expect(p.lng).toBeGreaterThan(106.7);
  expect(p.lat-10.77).toBeCloseTo(.000904,5);
 });
 it('rejects giant mesh without silently dropping it',()=>expect(()=>groupSpatialBounds([{min:[0,0,0],max:[401,2,20]}])).toThrow());
});
