import covers from '../public/universities/gallery/covers.json' with {type: 'json'};
import campusAttributions from '../public/universities/attributions.json' with {type: 'json'};

/** Licensed local covers, keyed only by stable catalogue university_id.
 * Keep legacy paths and creator metadata where a licensed photo already exists.
 * Display universityPhotoCredits wherever these images are shown.
 */
export type UniversityMedia = {
  image?: string;
  imageAlt?: string;
  logo?: string;
  logoAlt?: string;
  sourceUrl: string;
  credit?: string;
  license?: string;
  licenseUrl?: string;
  creatorUrl?: string;
};

/** Keys match the maintained catalogue's stable university_id values. */
const legacyMedia: Readonly<Record<string, UniversityMedia | undefined>> = {
  "63aeb941-3434-54bd-9add-4cd60040b76b": {
    "image": "/universities/manchester.jpg",
    "imageAlt": "University of Manchester historic buildings on Oxford Road",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:The_University_Of_Manchester_Oxford_Road.jpg",
    "credit": "MichaelDavidBeckwith / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:MichaelDavidBeckwith"
  },
  "4653fee4-46a2-5a0b-a6e6-4190018b2eea": {
    "image": "/universities/oxford.jpg",
    "imageAlt": "Radcliffe Camera at the University of Oxford, viewed from the northwest",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Radcliffe_Camera_Oxford_2018_03.jpg",
    "credit": "Julian Herzog / Wikimedia Commons",
    "license": "CC BY 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Julian_Herzog"
  },
  "180c3dea-41b6-581d-a7b0-25e62fce19cb": {
    "image": "/universities/cambridge.jpg",
    "imageAlt": "King’s College Chapel and Gibbs Building, University of Cambridge",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:20130215_Kings_College_Chapel_Hi-res_01.jpg",
    "credit": "Dmitry Tonkonog / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Heuschrecke"
  },
  "be23b386-f683-5ff2-91a2-48dd8c30f56d": {
    "image": "/universities/ucl.jpg",
    "imageAlt": "Wilkins Building and main quadrangle at University College London",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wilkins_Building_1,_UCL,_London_-_Diliff.jpg",
    "credit": "Diliff / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Diliff"
  },
  "90ee047a-f66d-55b4-b79e-678350d1aed3": {
    "image": "/universities/edinburgh.jpg",
    "imageAlt": "Old College courtyard at the University of Edinburgh",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Old_College,_Edinburgh_University.jpg",
    "credit": "Chrysi Chrysochou / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "5d82e4a8-aecb-5a0f-a27e-866d021ba53e": {
    "image": "/universities/sheffield.jpg",
    "imageAlt": "Firth Court at the University of Sheffield",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Firth_Court_070416.jpg",
    "credit": "Paolo Margari from Sheffield, United Kingdom / Italy / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.flickr.com/people/97544179@N00"
  },
  "18fb17d6-8e1c-5309-a520-96fb301f5e15": {
    "image": "/universities/southampton.jpg",
    "imageAlt": "Rainbow over Hartley Library at the University of Southampton",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Hartley_Library_Rainbow.jpg",
    "credit": "Plug cryostat / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en"
  },
  "a3ba1120-2dd0-5813-98f5-d857739ca91d": {
    "image": "/universities/bristol.jpg",
    "imageAlt": "Wills Memorial Building at the University of Bristol",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wills_Memorial_Building_001.jpg",
    "credit": "Hamburg103a / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "6679be37-ff86-5b20-9a12-f31f7b8072a3": {
    "image": "/universities/leeds.jpg",
    "imageAlt": "Parkinson Building at the University of Leeds",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Parkinson_Building,_Leeds_University,_England-12Sept2010.jpg",
    "credit": "Tim Green from Bradford / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/photos/93416311@N00"
  },
  "a7336d43-dd42-587b-8bf6-4714f6d8fa14": {
    "image": "/universities/melbourne.jpg",
    "imageAlt": "Old Arts Building at the University of Melbourne, Parkville campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Old_Arts_Building._Parkville_Campus_of_University_of_Melbourne_(cropped).JPG",
    "credit": "Polly clip; source crop by SlimVirgin / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "b5ace464-0f9a-5628-93ee-16b257678b12": {
    "image": "/universities/monash.jpg",
    "imageAlt": "Woodside Building for Technology and Design at Monash University, Clayton campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Woodside_Building_for_Technology_and_Design,_Monash_University,_Clayton_campus.jpg",
    "credit": "Monash Information Technology / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "55c1f0c0-e97c-53e6-b91b-eb808e2f3fe2": {
    "image": "/universities/helsinki.jpg",
    "imageAlt": "Korona building at the University of Helsinki, Viikki campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Infokeskus_Korona_1999.jpg",
    "credit": "Kulttuurinavigaattori / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Kulttuurinavigaattori"
  },
  "c995e79a-4ab0-50e9-a6f8-6140c4449924": {
    "image": "/universities/ubc.jpg",
    "imageAlt": "Irving K. Barber Learning Centre at the University of British Columbia, Vancouver campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Irving_K_Barber_01.jpg",
    "credit": "Xicotencatl / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Xicotencatl"
  },
  "8109314b-c819-5879-9aec-5c397adf892d": {
    "image": "/universities/princeton.jpg",
    "imageAlt": "Nassau Hall at Princeton University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Nassau_Hall_-_Princeton_University_-_Princeton,_NJ_-_DSC00807.jpg",
    "credit": "Daderot / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Daderot"
  },
  "6b43a5a4-d5a6-5690-ab82-264271d6cc7d": {
    "image": "/universities/glasgow.jpg",
    "imageAlt": "Wolfson Medical School Building at the University of Glasgow",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wolfson_Medical_School_Building,_University_of_Glasgow_-_geograph.org.uk_-_6195941.jpg",
    "credit": "Mark Anderson / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.geograph.org.uk/profile/760"
  },
  "0594b60f-db06-5ac8-8d45-ecbfda5f4eb7": {
    "image": "/universities/liverpool.jpg",
    "imageAlt": "Victoria Building at the University of Liverpool",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Victoria_Building,_University_of_Liverpool_2019.jpg",
    "credit": "Rodhullandemu / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Rodhullandemu"
  },
  "79899133-3f5e-55a5-a739-41b677954036": {
    "image": "/universities/nottingham.jpg",
    "imageAlt": "Trent Building at the University of Nottingham in snow",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_Park_MMB_%C2%AB76_Trent_Building.jpg",
    "credit": "mattbuck / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Mattbuck"
  },
  "45bf7db4-a1fe-5ca2-bd63-26aa5b405ffb": {
    "image": "/universities/sydney.jpg",
    "imageAlt": "Main Quadrangle at the University of Sydney",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:SydneyUniversity_MainQuadrangle_panorama_270.jpg",
    "credit": "Toby Hudson / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:99of9"
  },
  "094f1d93-a33e-59b5-b143-b40a2f8cec37": {
    "image": "/universities/unsw.jpg",
    "imageAlt": "Main Walkway at UNSW Sydney, Kensington campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Walkway,_Lower_campus_UNSW.jpg",
    "credit": "J Bar / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0/",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:J_Bar"
  },
  "84e7ee65-8e25-5e3c-b4ea-2e748a0d9165": {
    "image": "/universities/queensland.jpg",
    "imageAlt": "Steele Building and Great Court at the University of Queensland",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:UQ-SteeleBldg800.jpg",
    "credit": "Gaz / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0/",
    "creatorUrl": "https://en.wikipedia.org/wiki/User:Gaz"
  },
  "f4750841-e20f-513c-81ee-005b13ab147e": {
    "image": "/universities/anu.jpg",
    "imageAlt": "Pond at University House, Australian National University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Pond_at_University_House_at_the_ANU_September_2017.jpg",
    "credit": "Nick-D / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nick-D"
  },
  "2d363ef8-cb6f-5984-90a5-143fbb68cbc2": {
    "image": "/universities/deakin.jpg",
    "imageAlt": "Deakin University Burwood campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Deakin_University_Burwood_Campus.jpg",
    "credit": "Donaldytong / Wikimedia Commons",
    "license": "Public domain",
    "licenseUrl": "https://commons.wikimedia.org/wiki/File:Deakin_University_Burwood_Campus.jpg#Licensing",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Donaldytong"
  },
  "f196bd21-362c-5dbb-a6c1-0031645cae22": {
    "image": "/universities/auckland.jpg",
    "imageAlt": "Clock Tower building at the University of Auckland",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Auckland_Clock_Tower.jpg",
    "credit": "Colin Rose from Montreal, Canada / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/people/73416633@N00"
  },
  "25fc4480-4149-55bf-baf7-a42e96249732": {
    "image": "/universities/otago.jpg",
    "imageAlt": "Clocktower Building at the University of Otago, Dunedin",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Otago.jpg",
    "credit": "Ulrich Lange, Dunedin, New Zealand / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "a68df9f2-904f-5592-be09-b7aba5b98326": {
    "image": "/universities/massey.jpg",
    "imageAlt": "Massey University Manawatū campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Massey_University_Manawat%C5%AB_campus_2010.jpg",
    "credit": "Massey University / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "a9a42264-95f3-5805-ad4b-194a6bfa8176": {
    "image": "/universities/mcgill.jpg",
    "imageAlt": "Arts Building at McGill University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Arts_Building,_McGill_University,_Aug_31_2022.jpg",
    "credit": "D. Benjamin Miller / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en"
  },
  "ec9aa0a2-63c9-502f-9636-5c788ac901e3": {
    "image": "/universities/toronto.jpg",
    "imageAlt": "University College main building, University of Toronto, St. George campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Toronto_university.jpg",
    "credit": "Xinli2 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "33ff6075-12f6-5510-b5b1-15f55b3f5e75": {
    "image": "/universities/alberta.jpg",
    "imageAlt": "Old Arts Building at the University of Alberta, lit at night",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Alberta%27s_Old_Arts_Building,_August_2024.jpg",
    "credit": "Ansony89 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Ansony89"
  },
  "70cf7d7e-f3d8-55bc-9f57-10680903ee4d": {
    "image": "/universities/waterloo.jpg",
    "imageAlt": "Dana Porter Library at the University of Waterloo",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Dana_Porter_Library_-_Waterloo,_ON.jpg",
    "credit": "JFVoll / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:JFVoll"
  },
  "f8b2317b-28d7-5667-9d7d-e7451ebcef24": {
    "image": "/universities/ottawa.jpg",
    "imageAlt": "Tabaret Hall at the University of Ottawa",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Tabaret_Hall_Ottawa_2014.jpg",
    "credit": "JustSomePics / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:JustSomePics"
  },
  "a25cacd1-744e-54dc-832b-62dbc7083957": {
    "image": "/universities/berkeley.jpg",
    "imageAlt": "Doe Memorial Library and Sather Tower at the University of California, Berkeley",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:UCBerkeleyCampus.jpg",
    "credit": "brainchildvn on Flickr / Wikimedia Commons",
    "license": "CC BY 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/2.0",
    "creatorUrl": "https://www.flickr.com/photos/brainchildvn/"
  },
  "2df5241a-fc32-57d4-9d69-aa0ec05d633a": {
    "image": "/universities/harvard.jpg",
    "imageAlt": "Memorial Hall at Harvard University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Harvard_University_Memorial_Hall_far.jpg",
    "credit": "Ryan Pflaum / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "5ddc0c8b-fda6-5158-a4d9-38c32d437aa1": {
    "image": "/universities/indiana.jpg",
    "imageAlt": "Sample Gates at Indiana University Bloomington",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Indiana_University_Bloomington_Sample_Gates_-_panoramio.jpg",
    "credit": "SUZUKI Hironobu / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://web.archive.org/web/20161010041056/http://www.panoramio.com/user/178725?with_photo_id=911121"
  },
  "b2b9bb3a-f6ab-57e9-8fa9-a2fc805a2eba": {
    "image": "/universities/wisconsin.jpg",
    "imageAlt": "Bascom Hill at the University of Wisconsin-Madison",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:University_of_Wisconsin%E2%80%93Madison_August_2022_16_(Bascom_Hill).jpg",
    "credit": "Michael Barera / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Michael_Barera"
  },
  "16e68c66-be22-5aee-9967-732efaf3275a": {
    "image": "/universities/boston.jpg",
    "imageAlt": "Marsh Chapel and Marsh Plaza at Boston University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Marsh_Chapel.jpg",
    "credit": "Brian Chang-Yun Hsu / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Hsuc"
  },
  "509b5a60-026f-56f7-addd-198c40e51152": {
    "image": "/universities/eth.jpg",
    "imageAlt": "Main building of ETH Zurich",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Z%C3%BCrich_ETH,_Federal_Institute_of_Technology_Building_(Ank_Kumar)_05.jpg",
    "credit": "Ank Kumar / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Ank_gsx"
  },
  "fc3e50fb-a703-5599-9c7e-068cc420eff3": {
    "image": "/universities/epfl.jpg",
    "imageAlt": "Rolex Learning Center at EPFL, lit at night",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Rolex_Learning_center.jpg",
    "credit": "Mikado1201 / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Mikado1201"
  },
  "37d6053a-574c-5c21-8919-c7d10c08bf73": {
    "image": "/universities/delft.jpg",
    "imageAlt": "Library building at Delft University of Technology",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:TU-Delft-Bibl-5.jpg",
    "credit": "Nol Aders / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nol_Aders"
  },
  "57fd6df2-5bd4-5ba8-85cf-add03f519bec": {
    "image": "/universities/aalto.jpg",
    "imageAlt": "Aalto University Undergraduate Centre, Otaniemi campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Otaniemi,Espoo,_Aalto_University.jpg",
    "credit": "Ranerana / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "09ef71d5-6161-57b0-8295-8775980a1aed": {
    "image": "/universities/kth.jpg",
    "imageAlt": "Main Building of KTH Royal Institute of Technology",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Building,_KTH_Royal_Institute_of_Technology,_June_29_2023.jpg",
    "credit": "Jason Li / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "9e13bb2f-6300-5893-946e-67321704c9f4": {
    "image": "/universities/bonn.jpg",
    "imageAlt": "Main building of the University of Bonn, viewed from the south",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Universit%C3%A4t_Bonn.jpg",
    "credit": "Thomas Wolf (Der Wolf im Wald) / Wikimedia Commons",
    "license": "CC BY-SA 2.5",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.5",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Der_Wolf_im_Wald"
  },
  "787894de-1d69-5995-97b5-cf8ee1d9d1e1": {
    "image": "/universities/bologna.jpg",
    "imageAlt": "Palazzo Poggi courtyard at the University of Bologna",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Bologna_-_Palazzo_Poggi_3399.jpg",
    "credit": "Phyrexian / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Phyrexian"
  },
  "964391e4-8d54-56f8-a0f4-f5f1513bb7b5": {
    "image": "/universities/nus.jpg",
    "imageAlt": "Manasseh Meyer Building at the National University of Singapore, Bukit Timah campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Manasseh_Meyer_Building,_National_University_of_Singapore_Bukit_Timah_Campus,_October_2025.jpg",
    "credit": "GoAheadFan95 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  },
  "0af3bd02-206c-59f8-90f7-4e298178c00e": {
    "image": "/universities/ntu.jpg",
    "imageAlt": "Interior of the Library Outpost at Nanyang Technological University, Singapore",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:2016-08-18_Nanyang_Technological_University_Library_Outpost_SG_WMN0001.jpg",
    "credit": "WNakamura / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:WNakamura"
  },
  "8015abb1-37cc-53d8-a0c4-4b9521ac4e3d": {
    "image": "/universities/hku.jpg",
    "imageAlt": "Main Building and clock tower at the University of Hong Kong",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Main_Building_of_the_University_of_Hong_Kong_and_clock_tower.JPG",
    "credit": "Adon3465 / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "8083f95f-c583-5814-b34f-60f88e3ba55f": {
    "image": "/universities/cuhk.jpg",
    "imageAlt": "Interior of Li Ping Medical Library, Chinese University of Hong Kong",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Li_Ping_Medical_Library.jpg",
    "credit": "Nv7801 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Nv7801"
  },
  "1bed0b8d-5fb5-5e6a-a7d9-b92a7984da43": {
    "image": "/universities/nagoya.jpg",
    "imageAlt": "Toyoda Auditorium at Nagoya University, Higashiyama campus",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Nagoya_University_dk4591.jpg",
    "credit": "DrKssn / Wikimedia Commons",
    "license": "CC BY-SA 3.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:DrKssn"
  },
  "09d219e2-e8ec-5503-9398-4286520a257d": {
    "image": "/universities/uppsala.jpg",
    "imageAlt": "Main building of Uppsala University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Universitas_Regia_Upsaliensis.jpg",
    "credit": "David Castor / Wikimedia Commons",
    "license": "CC0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "creatorUrl": "https://commons.wikimedia.org/wiki/User:Dcastor"
  },
  "24231aaf-7898-5252-8fef-6ffa00e166a7": {
    "image": "/universities/dublin.jpg",
    "imageAlt": "Campanile at Trinity College Dublin",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Trinity_College_Dublin_-_campanile_-_geograph.org.uk_-_6040099.jpg",
    "credit": "N Chadwick / Wikimedia Commons",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "creatorUrl": "https://www.geograph.org.uk/profile/3101"
  },
  "f455200a-5855-5535-8c61-bec1ceaa455a": {
    "image": "/universities/lund.jpg",
    "imageAlt": "Main university building at Lund University",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Lunds_universitetshus.jpg",
    "credit": "Loue1111 / Wikimedia Commons",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
  }
};

export const universityMedia: Readonly<Record<string, UniversityMedia | undefined>> = {...covers, ...legacyMedia};

/** One credit per selected cover; do not also credit the superseded gallery copy. */
export const universityPhotoCredits = [
  ...campusAttributions,
  ...Object.entries(covers).filter(([id]) => !legacyMedia[id]?.image).map(([key, cover]) => ({...cover, key, creatorUrl: undefined})),
];
